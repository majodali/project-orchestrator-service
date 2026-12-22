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
 * (specification of P2-N262 §6; this node, P2-N267, criterion 2):
 * bounded by the request's own remaining budget, naming which of the
 * three outcomes it hit when the read cannot be made.
 */

const LOG_GROUP = "/aws/lambda/project-orchestrator-service";
const UNBOUNDED = () => Number.POSITIVE_INFINITY;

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

  it("filters the function's own log group with the timeouts pattern, over the last 24 hours", async () => {
    let seen: Parameters<LogEventsClient["filterLogEvents"]>[0] | undefined;
    const now = 1_000_000_000_000;
    await readKilledRequests(
      fakeClient([], (args) => (seen = args)),
      LOG_GROUP,
      () => now,
      UNBOUNDED,
    );
    expect(seen?.logGroupName).toBe(LOG_GROUP);
    expect(seen?.filterPattern).toBe(TIMEOUTS_FILTER_PATTERN);
    expect(seen?.endTime).toBe(now);
    expect(seen?.startTime).toBe(now - 24 * 60 * 60 * 1000);
    expect(seen?.limit).toBe(200);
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
    expect(result).toEqual({ ok: true, entries: [] });
  });

  it("answers out-of-budget when the request has no time left to even start", async () => {
    const result = await readKilledRequests(
      fakeClient([]),
      LOG_GROUP,
      () => 0,
      () => 0,
    );
    expect(result).toEqual({ ok: false, reason: "out-of-budget" });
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
    expect(result).toEqual({ ok: false, reason: "out-of-budget" });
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
