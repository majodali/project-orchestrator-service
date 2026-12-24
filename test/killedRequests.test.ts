import { describe, expect, it } from "vitest";

import {
  TIMEOUTS_FILTER_PATTERN,
  readKilledRequests,
} from "../src/model/killedRequests.js";
import type {
  LogEventsClient,
  RawLogEvent,
} from "../src/model/killedRequests.js";

/**
 * The errors page's read of a request killed at its limit
 * (specification of P2-N262 §6; node P2-N267, criterion 2; node
 * P2-N315: the read walks its window through the same shared walk
 * `service_ops_read` uses, so a window page's own `nextToken` is
 * followed rather than discarded).
 */

const LOG_GROUP = "/aws/lambda/project-orchestrator-service";
const UNBOUNDED = () => Number.POSITIVE_INFINITY;
const ONE_HOUR_MS = 60 * 60 * 1000;
const WINDOW_MS = 24 * ONE_HOUR_MS;

function fakeClient(
  events: readonly RawLogEvent[],
  onCall?: (args: Parameters<LogEventsClient["filterLogEvents"]>[0]) => void,
): LogEventsClient {
  return {
    async filterLogEvents(args) {
      onCall?.(args);
      return { events };
    },
  };
}

function erroringClient(err: Error): LogEventsClient {
  return {
    async filterLogEvents() {
      throw err;
    },
  };
}

describe("readKilledRequests", () => {
  it("answers refused when no log group is configured — outside Lambda", async () => {
    const result = await readKilledRequests(
      fakeClient([]),
      undefined,
      () => 0,
      UNBOUNDED,
    );
    expect(result).toEqual({ ok: false, reason: "refused" });
  });

  it("filters the function's own log group with the timeouts pattern, over the last 24 hours (node P2-N315: the first slice, not one 24-hour call)", async () => {
    let seen: Parameters<LogEventsClient["filterLogEvents"]>[0] | undefined;
    const now = 1_000_000_000_000;
    await readKilledRequests(
      fakeClient([], (args) => (seen ??= args)),
      LOG_GROUP,
      () => now,
      UNBOUNDED,
    );
    expect(seen?.logGroupName).toBe(LOG_GROUP);
    expect(seen?.filterPattern).toBe(TIMEOUTS_FILTER_PATTERN);
    expect(seen?.endTime).toBe(now);
    expect(seen?.startTime).toBe(now - ONE_HOUR_MS);
    expect(seen?.limit).toBe(201);
  });

  it("walks the window in one-hour slices, newest first — the first over the last hour, the twenty-fourth starting a full day back (node P2-N315, criterion 1)", async () => {
    const calls: Parameters<LogEventsClient["filterLogEvents"]>[0][] = [];
    const now = 1_000_000_000_000;
    await readKilledRequests(
      fakeClient([], (args) => calls.push(args)),
      LOG_GROUP,
      () => now,
      UNBOUNDED,
    );
    expect(calls).toHaveLength(24);
    expect(calls[0]?.startTime).toBe(now - ONE_HOUR_MS);
    expect(calls[0]?.endTime).toBe(now);
    expect(calls[23]?.startTime).toBe(now - WINDOW_MS);
    for (let i = 1; i < calls.length; i++) {
      expect(calls[i]!.endTime).toBe(calls[i - 1]!.startTime);
    }
  });

  it("follows a slice's own nextToken, so an empty first page does not hide a later one — the defect itself (node P2-N315)", async () => {
    const requestId = "3f4c4e4b-abcd-1234-efab-1234567890ab";
    const reportEvent: RawLogEvent = {
      timestamp: 1_765_000_000_000,
      logStreamName: "stream-1",
      message:
        `REPORT RequestId: ${requestId}\tDuration: 29003.37 ms\tBilled Duration: 29000 ms\t` +
        `Memory Size: 1024 MB\tMax Memory Used: 255 MB\tStatus: timeout`,
    };
    let firstPageAnswered = false;
    const client: LogEventsClient = {
      async filterLogEvents(args) {
        if (!firstPageAnswered && args.nextToken === undefined) {
          firstPageAnswered = true;
          return { events: [], nextToken: "page-2" };
        }
        if (args.nextToken === "page-2") {
          return { events: [reportEvent] };
        }
        return { events: [] };
      },
    };
    const result = await readKilledRequests(
      client,
      LOG_GROUP,
      () => 0,
      UNBOUNDED,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.entries.map((e) => e.requestId)).toContain(requestId);
  });

  it("keeps a slice's own entries when a later slice is aborted, naming out-of-budget (node P2-N315, criterion 3)", async () => {
    const requestId = "3f4c4e4b-abcd-1234-efab-1234567890ab";
    const reportEvent: RawLogEvent = {
      timestamp: 1,
      logStreamName: "stream-1",
      message:
        "REPORT RequestId: 3f4c4e4b-abcd-1234-efab-1234567890ab\tDuration: 1 ms\t" +
        "Billed Duration: 1 ms\tMemory Size: 128 MB\tMax Memory Used: 64 MB\tStatus: timeout",
    };
    let callIndex = 0;
    const client: LogEventsClient = {
      async filterLogEvents() {
        callIndex += 1;
        if (callIndex === 1) return { events: [reportEvent] };
        const err = new Error("aborted");
        err.name = "AbortError";
        throw err;
      },
    };
    const result = await readKilledRequests(
      client,
      LOG_GROUP,
      () => 0,
      UNBOUNDED,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.complete).toBe(false);
    expect(result.stoppedBecause).toBe("out-of-budget");
    expect(result.entries.map((e) => e.requestId)).toEqual([requestId]);
  });

  it("answers limit-reached when a slice alone holds more than the events cap (node P2-N315, criterion 3)", async () => {
    const events: RawLogEvent[] = Array.from({ length: 201 }, (_, i) => ({
      timestamp: i,
      logStreamName: "stream-1",
      message:
        `REPORT RequestId: 00000000-0000-0000-0000-${String(i).padStart(12, "0")}\t` +
        `Duration: 1 ms\tBilled Duration: 1 ms\tMemory Size: 128 MB\tMax Memory Used: 64 MB\tStatus: timeout`,
    }));
    const result = await readKilledRequests(
      fakeClient(events),
      LOG_GROUP,
      () => 0,
      UNBOUNDED,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.complete).toBe(false);
    expect(result.stoppedBecause).toBe("limit-reached");
  });

  it("answers complete, with no searched, when every slice is read to exhaustion (node P2-N315, criterion 3)", async () => {
    const result = await readKilledRequests(
      fakeClient([]),
      LOG_GROUP,
      () => 0,
      UNBOUNDED,
    );
    expect(result).toEqual({ ok: true, entries: [], complete: true });
  });

  it("parses one REPORT line to the identifier, duration, memory and stream alone — this child's own test (criterion 5)", async () => {
    const result = await readKilledRequests(
      fakeClient([
        {
          timestamp: 1_765_000_000_000,
          logStreamName: "2026/12/08/[$LATEST]abcdef0123456789abcdef0123456789",
          message:
            "REPORT RequestId: 3f4c4e4b-abcd-1234-efab-1234567890ab\tDuration: 29003.37 ms\tBilled Duration: 29000 ms\tMemory Size: 1024 MB\tMax Memory Used: 255 MB\tStatus: timeout",
        },
      ]),
      LOG_GROUP,
      () => 0,
      UNBOUNDED,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.entries).toEqual([
      {
        ts: new Date(1_765_000_000_000).toISOString(),
        requestId: "3f4c4e4b-abcd-1234-efab-1234567890ab",
        durationMs: 29003.37,
        memoryUsedMb: 255,
        logStream: "2026/12/08/[$LATEST]abcdef0123456789abcdef0123456789",
      },
    ]);
  });

  it("masks an account number in a log stream name", async () => {
    const result = await readKilledRequests(
      fakeClient([
        {
          timestamp: 0,
          logStreamName: "2026/12/08/[123456789012]abcdef",
          message:
            "REPORT RequestId: req-1\tDuration: 1 ms\tBilled Duration: 1 ms\tMemory Size: 128 MB\tMax Memory Used: 64 MB\tStatus: timeout",
        },
      ]),
      LOG_GROUP,
      () => 0,
      UNBOUNDED,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.entries[0]?.logStream).toBe("2026/12/08/[<account>]abcdef");
  });

  it("prefers the REPORT line's fields over the runtime's own kill message for the same request", async () => {
    const result = await readKilledRequests(
      fakeClient([
        {
          timestamp: 1,
          logStreamName: "stream-1",
          message:
            "2026-12-08T00:00:29Z\treq-1\tTask timed out after 29.00 seconds",
        },
        {
          timestamp: 2,
          logStreamName: "stream-1",
          message:
            "REPORT RequestId: req-1\tDuration: 29000 ms\tBilled Duration: 29000 ms\tMemory Size: 256 MB\tMax Memory Used: 255 MB\tStatus: timeout",
        },
      ]),
      LOG_GROUP,
      () => 0,
      UNBOUNDED,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]?.durationMs).toBe(29000);
    expect(result.entries[0]?.memoryUsedMb).toBe(255);
  });

  it("skips an event whose message matches none of the four platform shapes", async () => {
    const result = await readKilledRequests(
      fakeClient([{ timestamp: 0, logStreamName: "s", message: "nonsense" }]),
      LOG_GROUP,
      () => 0,
      UNBOUNDED,
    );
    expect(result).toEqual({ ok: true, entries: [], complete: true });
  });

  it("answers out-of-budget when the request has no time left to even start", async () => {
    const result = await readKilledRequests(
      fakeClient([]),
      LOG_GROUP,
      () => 0,
      () => 0,
    );
    expect(result).toEqual({
      ok: true,
      entries: [],
      complete: false,
      searched: {
        from: new Date(0).toISOString(),
        to: new Date(0).toISOString(),
      },
      stoppedBecause: "out-of-budget",
    });
  });

  it("answers out-of-budget when the AWS call does not finish in time", async () => {
    const client: LogEventsClient = {
      filterLogEvents(args) {
        return new Promise((_resolve, reject) => {
          args.abortSignal.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        });
      },
    };
    const result = await readKilledRequests(
      client,
      LOG_GROUP,
      () => 0,
      () => 5001, // remainingBudgetMs leaves 1ms after the 5000ms margin
    );
    expect(result).toEqual({
      ok: true,
      entries: [],
      complete: false,
      searched: {
        from: new Date(0).toISOString(),
        to: new Date(0).toISOString(),
      },
      stoppedBecause: "out-of-budget",
    });
  });

  it("answers no-permission on an AccessDeniedException", async () => {
    const err = new Error("not authorized");
    err.name = "AccessDeniedException";
    const result = await readKilledRequests(
      erroringClient(err),
      LOG_GROUP,
      () => 0,
      UNBOUNDED,
    );
    expect(result).toEqual({ ok: false, reason: "no-permission" });
  });

  it("answers refused on any other error", async () => {
    const result = await readKilledRequests(
      erroringClient(new Error("ResourceNotFoundException")),
      LOG_GROUP,
      () => 0,
      UNBOUNDED,
    );
    expect(result).toEqual({ ok: false, reason: "refused" });
  });
});
