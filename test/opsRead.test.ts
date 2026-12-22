import { describe, expect, it } from "vitest";

import {
  LOG_PATTERNS,
  serviceOpsRead,
  shapeLogEvent,
  validateOpsReadArgs,
} from "../src/model/opsRead.js";
import type { OpsReadArgs } from "../src/model/opsRead.js";
import type {
  LogEventsClient,
  RawLogEvent,
} from "../src/model/killedRequests.js";
import { WITHHELD_UNRECOGNISED_SHAPE } from "../src/model/platformLog.js";

/**
 * `service_ops_read` (specification of P2-N262 §7 to §9; this node,
 * P2-N268). Criterion 1's seven refusals, each named so a test can
 * point at the one it covers; criterion 3's caps; and the allowlist
 * of shapes and masking table criterion 3 also holds to, with one
 * crafted batch carrying all four never-shown cases.
 */

const UNBOUNDED = () => Number.POSITIVE_INFINITY;
const LOG_GROUP = "/aws/lambda/project-orchestrator-service";
const VALID_REQUEST_ID = "3f4c4e4b-abcd-1234-efab-1234567890ab";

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

describe("validateOpsReadArgs", () => {
  it("refuses an argument the schema does not name", () => {
    const result = validateOpsReadArgs({ subject: "stack", extra: 1 });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected refusal");
    expect(result.message).toContain('"extra"');
  });

  it("refuses a subject outside log, request, stack", () => {
    const result = validateOpsReadArgs({ subject: "insights" });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected refusal");
    expect(result.message).toContain("subject");
  });

  it("refuses a missing subject", () => {
    const result = validateOpsReadArgs({});
    expect(result.ok).toBe(false);
  });

  it("refuses pattern absent for subject log", () => {
    const result = validateOpsReadArgs({ subject: "log" });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected refusal");
    expect(result.message).toContain("pattern is required");
  });

  it("refuses an unknown pattern for subject log", () => {
    const result = validateOpsReadArgs({ subject: "log", pattern: "insights" });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected refusal");
    expect(result.message).toContain("pattern must be one of");
  });

  it("refuses pattern given with subject stack", () => {
    const result = validateOpsReadArgs({ subject: "stack", pattern: "errors" });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected refusal");
    expect(result.message).toContain('not "stack"');
  });

  it("refuses pattern given with subject request", () => {
    const result = validateOpsReadArgs({
      subject: "request",
      pattern: "errors",
      requestId: VALID_REQUEST_ID,
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected refusal");
    expect(result.message).toContain('not "request"');
  });

  it("refuses window outside 1h, 6h, 24h", () => {
    const result = validateOpsReadArgs({
      subject: "log",
      pattern: "errors",
      window: "7d",
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected refusal");
    expect(result.message).toContain("window must be one of");
  });

  it("refuses requestId absent for subject request", () => {
    const result = validateOpsReadArgs({ subject: "request" });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected refusal");
    expect(result.message).toContain("requestId is required");
  });

  it("refuses a requestId not matching the UUID pattern", () => {
    const result = validateOpsReadArgs({
      subject: "request",
      requestId: "not-a-uuid",
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected refusal");
    expect(result.message).toContain("requestId is required");
  });

  it("refuses requestId given with subject log", () => {
    const result = validateOpsReadArgs({
      subject: "log",
      pattern: "errors",
      requestId: VALID_REQUEST_ID,
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected refusal");
    expect(result.message).toContain('not "log"');
  });

  it("refuses requestId given with subject stack", () => {
    const result = validateOpsReadArgs({
      subject: "stack",
      requestId: VALID_REQUEST_ID,
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected refusal");
    expect(result.message).toContain('not "stack"');
  });

  it("accepts a bare stack subject", () => {
    const result = validateOpsReadArgs({ subject: "stack" });
    expect(result).toEqual({ ok: true, args: { subject: "stack" } });
  });

  it("accepts log with a default window and limit", () => {
    const result = validateOpsReadArgs({ subject: "log", pattern: "errors" });
    expect(result).toEqual({
      ok: true,
      args: { subject: "log", pattern: "errors", window: "24h", limit: 50 },
    });
  });

  it("clamps an out-of-range limit to the 200-event cap", () => {
    const result = validateOpsReadArgs({
      subject: "log",
      pattern: "errors",
      limit: 10_000,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect((result.args as { limit?: number }).limit).toBe(200);
  });

  it("accepts a valid request subject, defaulting its window to 24h", () => {
    const result = validateOpsReadArgs({
      subject: "request",
      requestId: VALID_REQUEST_ID,
    });
    expect(result).toEqual({
      ok: true,
      args: { subject: "request", requestId: VALID_REQUEST_ID, window: "24h" },
    });
  });

  it("accepts a request subject with an explicit window", () => {
    const result = validateOpsReadArgs({
      subject: "request",
      requestId: VALID_REQUEST_ID,
      window: "1h",
    });
    expect(result).toEqual({
      ok: true,
      args: { subject: "request", requestId: VALID_REQUEST_ID, window: "1h" },
    });
  });

  it("refuses a window outside 1h, 6h, 24h for subject request", () => {
    const result = validateOpsReadArgs({
      subject: "request",
      requestId: VALID_REQUEST_ID,
      window: "7d",
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected refusal");
    expect(result.message).toContain("window must be one of");
  });
});

describe("shapeLogEvent — the allowlist of shapes and the masking table", () => {
  it("keeps only the §2 envelope's keys from the service's own service-error line", () => {
    const line = shapeLogEvent({
      timestamp: 0,
      message: JSON.stringify({
        event: "service-error",
        requestId: "r-1",
        project: "majodali/project-orchestrator-service",
        place: "task_close",
        step: "commit",
        ms: 12,
        class: "Error",
        message: "boom",
        secretField: "should never appear",
      }),
    });
    const parsed = JSON.parse(line.text) as Record<string, unknown>;
    expect(parsed.secretField).toBeUndefined();
    expect(parsed.event).toBe("service-error");
    expect(parsed.message).toBe("boom");
  });

  it("parses a REPORT line to its own fields, masking the log stream's account number", () => {
    const line = shapeLogEvent({
      timestamp: 0,
      logStreamName: "2026/12/08/[123456789012]abcdef",
      message:
        "REPORT RequestId: req-1\tDuration: 1 ms\tBilled Duration: 1 ms\tMemory Size: 128 MB\tMax Memory Used: 64 MB\tStatus: timeout",
    });
    const parsed = JSON.parse(line.text) as Record<string, unknown>;
    expect(parsed.logStream).toBe("2026/12/08/[<account>]abcdef");
    expect(parsed.requestId).toBe("req-1");
  });

  it("withholds anything that is neither the service's own envelope nor a platform line", () => {
    const line = shapeLogEvent({ timestamp: 0, message: "nonsense" });
    expect(line.text).toBe("withheld (unrecognised shape)");
  });

  it("caps one event's own text at 200 characters, with an ellipsis", () => {
    const line = shapeLogEvent({
      timestamp: 0,
      message: JSON.stringify({
        event: "service-error",
        message: "x".repeat(1000),
      }),
    });
    expect(line.text.length).toBe(200);
    expect(line.text.endsWith("…")).toBe(true);
  });

  it("masks a GitHub token, a JWT and an authorization value inside a service-error message", () => {
    const line = shapeLogEvent({
      timestamp: 0,
      message: JSON.stringify({
        event: "service-error",
        message:
          "token ghp_abcdefghijklmnopqrstuvwxyz0123456789 jwt " +
          "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U " +
          "authorization=secret-value",
      }),
    });
    expect(line.text).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    expect(line.text).not.toContain("secret-value");
    expect(line.text).toContain("<token>");
  });

  it("finds the envelope in a message the runtime prefixed with its own timestamp, request id and level (node P2-N308, specification §5)", () => {
    const line = shapeLogEvent({
      timestamp: 0,
      message:
        "2026-12-14T23:45:21.026Z\t3f4c4e4b-abcd-1234-efab-1234567890ab\tERROR\t" +
        JSON.stringify({ event: "service-error", message: "boom" }),
    });
    const parsed = JSON.parse(line.text) as Record<string, unknown>;
    expect(parsed.event).toBe("service-error");
    expect(parsed.message).toBe("boom");
  });

  it("unwraps the envelope once from the runtime's own structured record (node P2-N308, specification §5)", () => {
    const line = shapeLogEvent({
      timestamp: 0,
      message: JSON.stringify({
        timestamp: "2026-12-14T23:45:21.026Z",
        level: "ERROR",
        requestId: "3f4c4e4b-abcd-1234-efab-1234567890ab",
        message: JSON.stringify({ event: "service-error", message: "boom" }),
      }),
    });
    const parsed = JSON.parse(line.text) as Record<string, unknown>;
    expect(parsed.event).toBe("service-error");
    expect(parsed.message).toBe("boom");
  });

  it("still withholds a bare object whose event is not admitted, even with a string message field", () => {
    const line = shapeLogEvent({
      timestamp: 0,
      message: JSON.stringify({ event: "something-else", message: "x" }),
    });
    expect(line.text).toBe("withheld (unrecognised shape)");
  });

  it("parses a REPORT line wrapped in the runtime's own record as a REPORT line (node P2-N308, specification §5)", () => {
    const line = shapeLogEvent({
      timestamp: 0,
      message: JSON.stringify({
        timestamp: "2026-12-14T23:45:21.026Z",
        requestId: "req-1",
        message:
          "REPORT RequestId: req-1\tDuration: 1 ms\tBilled Duration: 1 ms\t" +
          "Memory Size: 128 MB\tMax Memory Used: 64 MB\tStatus: timeout",
      }),
    });
    const parsed = JSON.parse(line.text) as Record<string, unknown>;
    expect(parsed.kind).toBe("report");
    expect(parsed.requestId).toBe("req-1");
  });

  it("shapes a github-calls line to place, notBilled and only its non-zero families, inside the 200-character cap (node P2-N308, specification §6)", () => {
    const line = shapeLogEvent({
      timestamp: 0,
      message: JSON.stringify({
        event: "github-calls",
        requestId: "r-1",
        project: "majodali/project-orchestrator-service",
        place: "/mcp/:owner/:repo",
        ref: 0,
        stateRead: 3,
        journalRead: 0,
        otherRead: 0,
        tree: 0,
        commit: 0,
        refUpdate: 0,
        checkRuns: 0,
        pullRequest: 0,
        other: 0,
        notBilled: 1,
      }),
    });
    const parsed = JSON.parse(line.text) as Record<string, unknown>;
    expect(parsed).toEqual({
      place: "/mcp/:owner/:repo",
      notBilled: 1,
      stateRead: 3,
    });
    expect(parsed.event).toBeUndefined();
    expect(parsed.requestId).toBeUndefined();
    expect(parsed.project).toBeUndefined();
    expect(line.text.length).toBeLessThanOrEqual(200);
  });

  it("keeps a github-calls line with every family non-zero inside the 200-character cap (specification §6's arithmetic)", () => {
    const line = shapeLogEvent({
      timestamp: 0,
      message: JSON.stringify({
        event: "github-calls",
        requestId: "r-1",
        project: "majodali/project-orchestrator-service",
        place: "/mcp/:owner/:repo",
        ref: 100,
        stateRead: 100,
        journalRead: 100,
        otherRead: 100,
        tree: 100,
        commit: 100,
        refUpdate: 100,
        checkRuns: 100,
        pullRequest: 100,
        other: 100,
        notBilled: 100,
      }),
    });
    expect(line.text.endsWith("…")).toBe(false);
    expect(line.text.length).toBeLessThanOrEqual(200);
  });
});

describe("serviceOpsRead", () => {
  it("answers refused for subject log when no log group is configured — outside Lambda", async () => {
    const answer = await serviceOpsRead(
      { subject: "log", pattern: "errors", window: "24h", limit: 50 },
      {},
    );
    expect(answer).toMatchObject({ ok: false, reason: "refused" });
  });

  it("filters the function's own log group with the named pattern, over the requested window", async () => {
    let seen: Parameters<LogEventsClient["filterLogEvents"]>[0] | undefined;
    const now = 1_000_000_000_000;
    await serviceOpsRead(
      { subject: "log", pattern: "slow-writes", window: "1h", limit: 50 },
      {
        logEventsClient: fakeClient([], (args) => (seen = args)),
        logGroupName: LOG_GROUP,
        now: () => now,
        getRemainingTimeMs: UNBOUNDED,
      },
    );
    expect(seen?.logGroupName).toBe(LOG_GROUP);
    expect(seen?.filterPattern).toBe(LOG_PATTERNS["slow-writes"]);
    expect(seen?.endTime).toBe(now);
    expect(seen?.startTime).toBe(now - 3_600_000);
    expect(seen?.limit).toBe(51);
  });

  it("answers log events newest first when every match fits under the cap", async () => {
    const events: RawLogEvent[] = [0, 1, 2].map((i) => ({
      timestamp: i,
      message: JSON.stringify({ event: "write-step", step: `s${i}`, ms: 1 }),
    }));
    const answer = await serviceOpsRead(
      // A single 1h window: one slice, so the fixture's own events
      // (which ignore the call's time bounds) are not counted once
      // per slice of a wider window.
      { subject: "log", pattern: "writes", window: "1h", limit: 50 },
      {
        logEventsClient: fakeClient(events),
        logGroupName: LOG_GROUP,
        now: () => 0,
        getRemainingTimeMs: UNBOUNDED,
      },
    );
    expect(answer.ok).toBe(true);
    if (!answer.ok) throw new Error("expected ok");
    const steps = answer.events.map(
      (e) => (JSON.parse(e.text) as { step: string }).step,
    );
    expect(steps).toEqual(["s2", "s1", "s0"]);
    expect(answer.moreAvailable).toBe(false);
    expect(answer.complete).toBe(true);
    expect(answer.searched).toBeUndefined();
  });

  it("flags moreAvailable when more events matched than the clamped limit", async () => {
    const events: RawLogEvent[] = [0, 1, 2].map((i) => ({
      timestamp: i,
      message: JSON.stringify({ event: "write-step", step: `s${i}`, ms: 1 }),
    }));
    const answer = await serviceOpsRead(
      { subject: "log", pattern: "writes", window: "24h", limit: 2 },
      {
        logEventsClient: fakeClient(events),
        logGroupName: LOG_GROUP,
        now: () => 0,
        getRemainingTimeMs: UNBOUNDED,
      },
    );
    expect(answer.ok).toBe(true);
    if (!answer.ok) throw new Error("expected ok");
    expect(answer.events).toHaveLength(2);
    expect(answer.moreAvailable).toBe(true);
    expect(answer.complete).toBe(false);
    expect(answer.stoppedBecause).toBe("limit-reached");
  });

  it("caps the whole answer's characters, cutting at an event boundary and saying how many were dropped", async () => {
    const big = "x".repeat(150);
    const events: RawLogEvent[] = Array.from({ length: 400 }, (_, i) => ({
      timestamp: i,
      message: JSON.stringify({ event: "write-step", step: big, ms: i }),
    }));
    const answer = await serviceOpsRead(
      { subject: "log", pattern: "writes", window: "24h", limit: 200 },
      {
        logEventsClient: fakeClient(events),
        logGroupName: LOG_GROUP,
        now: () => 0,
        getRemainingTimeMs: UNBOUNDED,
      },
    );
    expect(answer.ok).toBe(true);
    if (!answer.ok) throw new Error("expected ok");
    const totalChars = answer.events.reduce(
      (sum, e) => sum + e.ts.length + e.text.length,
      0,
    );
    expect(totalChars).toBeLessThanOrEqual(40_000);
    expect(answer.cutForAnswerCap).toBeGreaterThan(0);
    expect(answer.moreAvailable).toBe(true);
    expect(answer.complete).toBe(false);
    expect(answer.stoppedBecause).toBe("limit-reached");
  });

  it("reads every event for one request, oldest first, with a quoted filter term", async () => {
    let seen: Parameters<LogEventsClient["filterLogEvents"]>[0] | undefined;
    const events: RawLogEvent[] = [0, 1].map((i) => ({
      timestamp: i,
      message: JSON.stringify({ event: "write-step", step: `s${i}`, ms: 1 }),
    }));
    const answer = await serviceOpsRead(
      // A single 1h window: one slice, so the fixture's own events
      // (which ignore the call's time bounds) are not counted once
      // per slice of a wider window.
      { subject: "request", requestId: VALID_REQUEST_ID, window: "1h" },
      {
        logEventsClient: fakeClient(events, (args) => (seen = args)),
        logGroupName: LOG_GROUP,
        now: () => 1000,
        getRemainingTimeMs: UNBOUNDED,
      },
    );
    expect(seen?.filterPattern).toBe(`"${VALID_REQUEST_ID}"`);
    expect(seen?.startTime).toBe(1000 - 3_600_000);
    expect(answer.ok).toBe(true);
    if (!answer.ok) throw new Error("expected ok");
    const steps = answer.events.map(
      (e) => (JSON.parse(e.text) as { step: string }).step,
    );
    expect(steps).toEqual(["s0", "s1"]);
    expect(answer.complete).toBe(true);
  });

  it("defaults request's window to 24h, over the parent window's full span", async () => {
    let seen: Parameters<LogEventsClient["filterLogEvents"]>[0] | undefined;
    const answer = await serviceOpsRead(
      { subject: "request", requestId: VALID_REQUEST_ID, window: "24h" },
      {
        // A client that answers nothing: with the window's 24 slices
        // each exhausted (no events, no cut), the walk completes.
        logEventsClient: fakeClient([], (args) => (seen = args)),
        logGroupName: LOG_GROUP,
        now: () => 1000,
        getRemainingTimeMs: UNBOUNDED,
      },
    );
    expect(seen?.filterPattern).toBe(`"${VALID_REQUEST_ID}"`);
    expect(answer.ok).toBe(true);
    if (!answer.ok) throw new Error("expected ok");
    expect(answer.events).toEqual([]);
    expect(answer.complete).toBe(true);
  });

  it("continues a slice when an empty page carries a nextToken (criterion 4)", async () => {
    let calls = 0;
    const client: LogEventsClient = {
      async filterLogEvents() {
        calls += 1;
        if (calls === 1) return { events: [], nextToken: "page-2" };
        return {
          events: [
            {
              timestamp: 10,
              message: JSON.stringify({
                event: "write-step",
                step: "late",
                ms: 1,
              }),
            },
          ],
        };
      },
    };
    const answer = await serviceOpsRead(
      { subject: "log", pattern: "writes", window: "1h", limit: 50 },
      {
        logEventsClient: client,
        logGroupName: LOG_GROUP,
        now: () => 1_000_000,
        getRemainingTimeMs: UNBOUNDED,
      },
    );
    expect(calls).toBe(2);
    expect(answer.ok).toBe(true);
    if (!answer.ok) throw new Error("expected ok");
    expect(answer.complete).toBe(true);
    const steps = answer.events.map(
      (e) => (JSON.parse(e.text) as { step: string }).step,
    );
    expect(steps).toEqual(["late"]);
  });

  it("calls the window's slices newest first", async () => {
    const seenRanges: Array<{ startTime: number; endTime: number }> = [];
    const client: LogEventsClient = {
      async filterLogEvents(args) {
        seenRanges.push({ startTime: args.startTime, endTime: args.endTime });
        return { events: [] };
      },
    };
    const now = 10 * 3_600_000; // exactly 10 hours, in ms
    await serviceOpsRead(
      { subject: "log", pattern: "writes", window: "6h", limit: 50 },
      {
        logEventsClient: client,
        logGroupName: LOG_GROUP,
        now: () => now,
        getRemainingTimeMs: UNBOUNDED,
      },
    );
    expect(seenRanges).toEqual([
      { startTime: now - 3_600_000, endTime: now },
      { startTime: now - 7_200_000, endTime: now - 3_600_000 },
      { startTime: now - 10_800_000, endTime: now - 7_200_000 },
      { startTime: now - 14_400_000, endTime: now - 10_800_000 },
      { startTime: now - 18_000_000, endTime: now - 14_400_000 },
      { startTime: now - 21_600_000, endTime: now - 18_000_000 },
    ]);
  });

  it("answers complete with no events, and no searched, when the whole window is exhausted with no matches", async () => {
    const answer = await serviceOpsRead(
      { subject: "log", pattern: "errors", window: "6h", limit: 50 },
      {
        logEventsClient: fakeClient([]),
        logGroupName: LOG_GROUP,
        now: () => 0,
        getRemainingTimeMs: UNBOUNDED,
      },
    );
    expect(answer).toMatchObject({ ok: true, events: [], complete: true });
    if (!answer.ok) throw new Error("expected ok");
    expect(answer.searched).toBeUndefined();
    expect(answer.stoppedBecause).toBeUndefined();
  });

  it("keeps events already found when an AbortError hits the second slice, answering complete: false (criterion 3)", async () => {
    let calls = 0;
    const client: LogEventsClient = {
      filterLogEvents(args) {
        calls += 1;
        if (calls === 1) {
          return Promise.resolve({
            events: [
              {
                timestamp: 1,
                message: JSON.stringify({
                  event: "write-step",
                  step: "first-slice",
                  ms: 1,
                }),
              },
            ],
          });
        }
        return new Promise((_resolve, reject) => {
          args.abortSignal.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        });
      },
    };
    const answer = await serviceOpsRead(
      { subject: "log", pattern: "writes", window: "6h", limit: 50 },
      {
        logEventsClient: client,
        logGroupName: LOG_GROUP,
        now: () => 0,
        // Just enough budget for the abort to land after the first
        // slice's call resolves, not before it starts.
        getRemainingTimeMs: () => 5001,
      },
    );
    expect(answer.ok).toBe(true);
    if (!answer.ok) throw new Error("expected ok");
    expect(answer.complete).toBe(false);
    expect(answer.stoppedBecause).toBe("out-of-budget");
    const steps = answer.events.map(
      (e) => (JSON.parse(e.text) as { step: string }).step,
    );
    expect(steps).toEqual(["first-slice"]);
  });

  it("answers ok with complete: false and stoppedBecause out-of-budget when the AWS call does not finish in time (criterion 2 and 3 — not a failure, specification §2)", async () => {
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
    const answer = await serviceOpsRead(
      { subject: "log", pattern: "errors", window: "24h", limit: 50 },
      {
        logEventsClient: client,
        logGroupName: LOG_GROUP,
        now: () => 0,
        getRemainingTimeMs: () => 5001,
      },
    );
    expect(answer).toMatchObject({
      ok: true,
      events: [],
      complete: false,
      stoppedBecause: "out-of-budget",
    });
  });

  it("answers out-of-budget before any call is made when the budget is already spent", async () => {
    const client: LogEventsClient = {
      async filterLogEvents() {
        throw new Error("should never be called");
      },
    };
    const answer = await serviceOpsRead(
      { subject: "log", pattern: "errors", window: "24h", limit: 50 },
      {
        logEventsClient: client,
        logGroupName: LOG_GROUP,
        now: () => 0,
        getRemainingTimeMs: () => 0,
      },
    );
    expect(answer).toMatchObject({
      ok: true,
      events: [],
      complete: false,
      stoppedBecause: "out-of-budget",
    });
  });

  it("answers no-permission on an AccessDeniedException", async () => {
    const err = new Error("not authorized");
    err.name = "AccessDeniedException";
    const client: LogEventsClient = {
      async filterLogEvents() {
        throw err;
      },
    };
    const answer = await serviceOpsRead(
      { subject: "log", pattern: "errors", window: "24h", limit: 50 },
      {
        logEventsClient: client,
        logGroupName: LOG_GROUP,
        getRemainingTimeMs: UNBOUNDED,
      },
    );
    expect(answer).toMatchObject({ ok: false, reason: "no-permission" });
  });

  it("the errors read shows the service's own error line and withholds an unrecognised one beside it (node P2-N308, criterion 7)", async () => {
    // fakeClient answers ascending, oldest first, the way FilterLogEvents
    // does — walkWindow reverses it to newest first, so the service-error
    // line (ts 2) is listed second here to come back first.
    const events: RawLogEvent[] = [
      {
        timestamp: 1,
        message: "INIT_START Runtime Version: nodejs:22.v41",
      },
      {
        // Kept under the 200-character event cap (specification §8) so
        // the shaped line round-trips through JSON.parse below.
        timestamp: 2,
        message: JSON.stringify({
          event: "service-error",
          requestId: "3f4c4e4b-abcd-1234-efab-1234567890ab",
          place: "task_close",
          step: "journal-append",
          class: "Error",
          message: "ENOTFOUND",
          ms: 12,
        }),
      },
    ];
    const answer = await serviceOpsRead(
      { subject: "log", pattern: "errors", window: "1h", limit: 50 },
      {
        logEventsClient: fakeClient(events),
        logGroupName: LOG_GROUP,
        now: () => 2,
        getRemainingTimeMs: UNBOUNDED,
      },
    );
    if (!answer.ok) throw new Error("expected ok");
    expect(answer.events).toHaveLength(2);
    const [serviceError, initStart] = answer.events;
    expect(JSON.parse(serviceError!.text)).toEqual({
      event: "service-error",
      requestId: "3f4c4e4b-abcd-1234-efab-1234567890ab",
      place: "task_close",
      step: "journal-append",
      class: "Error",
      message: "ENOTFOUND",
      ms: 12,
    });
    expect(initStart!.text).toBe(WITHHELD_UNRECOGNISED_SHAPE);
  });

  it("dispatches a stack subject to readStackInfo, answering refused with no client configured", async () => {
    const answer = await serviceOpsRead(
      { subject: "stack" } as OpsReadArgs,
      {},
    );
    expect(answer).toMatchObject({
      subject: "stack",
      ok: false,
      reason: "refused",
    });
  });
});

describe("a crafted log batch holding all four never-shown kinds (criterion 3)", () => {
  it("withholds or masks a secret value, a token, file content and the account number", () => {
    const secretValueLine = shapeLogEvent({
      timestamp: 0,
      message: "process.env dump: MCP_AUTH_TOKEN=super-secret-value-123",
    });
    const tokenLine = shapeLogEvent({
      timestamp: 0,
      message: JSON.stringify({
        event: "service-error",
        message:
          "failed with github_pat_11AAAAAAAAAAAAAAAAAAAA_abcdefghijklmnopqrstuvwxyz",
      }),
    });
    const fileContentLine = shapeLogEvent({
      timestamp: 0,
      message:
        "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG\n-----END PRIVATE KEY-----",
    });
    const accountNumberLine = shapeLogEvent({
      timestamp: 0,
      logStreamName: "2026/12/08/[987654321098]abcdef",
      message:
        "REPORT RequestId: req-1\tDuration: 1 ms\tBilled Duration: 1 ms\tMemory Size: 128 MB\tMax Memory Used: 64 MB",
    });

    // Neither a service envelope nor a platform line: withheld whole.
    expect(secretValueLine.text).toBe("withheld (unrecognised shape)");
    expect(fileContentLine.text).toBe("withheld (unrecognised shape)");

    // The service's own envelope: kept, but its message is masked.
    expect(tokenLine.text).not.toContain("github_pat_");
    expect(tokenLine.text).toContain("<token>");

    // A platform line: kept, but the account number in its log stream is masked.
    expect(accountNumberLine.text).not.toContain("987654321098");
    expect(accountNumberLine.text).toContain("<account>");
  });
});
