import { describe, expect, it } from "vitest";

import { readStackInfo } from "../src/model/stackInfo.js";
import type {
  RawAlias,
  RawFunctionConfiguration,
  RawStackDescription,
  RawStackEvent,
  StackInfoClient,
} from "../src/model/stackInfo.js";

/**
 * `service_ops_read`'s `stack` subject (specification of P2-N262 §10;
 * this node, P2-N268, criterion 2): the stack's status, its last
 * failed events, and the function's configuration and alias versions
 * — each read independently, so one AWS call's own failure never
 * hides what the other three answered.
 */

const STACK_NAME = "project-orchestrator-service";
const FUNCTION_NAME = "project-orchestrator-service-McpFunction";
const UNBOUNDED = () => Number.POSITIVE_INFINITY;

function fakeClient(overrides: Partial<StackInfoClient> = {}): StackInfoClient {
  return {
    describeStack: async () => ({}) as RawStackDescription,
    describeStackEvents: async () => [] as readonly RawStackEvent[],
    getFunctionConfiguration: async () => ({}) as RawFunctionConfiguration,
    getAlias: async () => ({}) as RawAlias,
    ...overrides,
  };
}

describe("readStackInfo", () => {
  it("answers refused when no stack or function is configured — outside Lambda", async () => {
    const result = await readStackInfo(
      fakeClient(),
      undefined,
      undefined,
      UNBOUNDED,
    );
    expect(result).toEqual({ ok: false, reason: "refused" });
  });

  it("answers out-of-budget when the request has no time left to even start", async () => {
    const result = await readStackInfo(
      fakeClient(),
      STACK_NAME,
      FUNCTION_NAME,
      () => 0,
    );
    expect(result).toEqual({ ok: false, reason: "out-of-budget" });
  });

  it("answers the stack's status, status reason and last update time", async () => {
    const result = await readStackInfo(
      fakeClient({
        describeStack: async () => ({
          stackStatus: "UPDATE_COMPLETE",
          stackStatusReason: undefined,
          lastUpdatedTime: new Date(1_765_000_000_000),
        }),
      }),
      STACK_NAME,
      FUNCTION_NAME,
      UNBOUNDED,
    );
    expect(result).toEqual({
      ok: true,
      stack: {
        status: "UPDATE_COMPLETE",
        statusReason: null,
        lastUpdatedTime: new Date(1_765_000_000_000).toISOString(),
      },
      failedEvents: [],
      function: {
        runtime: null,
        memorySize: null,
        timeout: null,
        codeSha: null,
        lastUpdateStatus: null,
      },
      aliases: { live: null, preprod: null },
    });
  });

  it("keeps only events whose status ends _FAILED, newest ten", async () => {
    const events: RawStackEvent[] = [
      {
        timestamp: new Date(1),
        logicalResourceId: "A",
        resourceStatus: "CREATE_COMPLETE",
        resourceStatusReason: undefined,
      },
      {
        timestamp: new Date(2),
        logicalResourceId: "B",
        resourceStatus: "UPDATE_FAILED",
        resourceStatusReason: "boom",
      },
      ...Array.from({ length: 12 }, (_, i) => ({
        timestamp: new Date(100 + i),
        logicalResourceId: `C${i}`,
        resourceStatus: "CREATE_FAILED",
        resourceStatusReason: "nope",
      })),
    ];
    const result = await readStackInfo(
      fakeClient({ describeStackEvents: async () => events }),
      STACK_NAME,
      FUNCTION_NAME,
      UNBOUNDED,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(Array.isArray(result.failedEvents)).toBe(true);
    const failed = result.failedEvents as unknown[];
    expect(failed).toHaveLength(10);
    expect(result.failedEvents).toEqual([
      {
        time: new Date(2).toISOString(),
        logicalId: "B",
        status: "UPDATE_FAILED",
        reason: "boom",
      },
      ...Array.from({ length: 9 }, (_, i) => ({
        time: new Date(100 + i).toISOString(),
        logicalId: `C${i}`,
        status: "CREATE_FAILED",
        reason: "nope",
      })),
    ]);
  });

  it("masks an account number in a failed event's reason", async () => {
    const result = await readStackInfo(
      fakeClient({
        describeStackEvents: async () => [
          {
            timestamp: new Date(1),
            logicalResourceId: "A",
            resourceStatus: "CREATE_FAILED",
            resourceStatusReason:
              "role arn:aws:iam::123456789012:role/x is invalid",
          },
        ],
      }),
      STACK_NAME,
      FUNCTION_NAME,
      UNBOUNDED,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    const [event] = result.failedEvents as { reason: string | null }[];
    expect(event?.reason).toBe("role arn:aws:iam::<account>:role/x is invalid");
  });

  it("answers the function's runtime, memory size, timeout, code sha and last update status", async () => {
    const result = await readStackInfo(
      fakeClient({
        getFunctionConfiguration: async () => ({
          runtime: "nodejs22.x",
          memorySize: 1024,
          timeout: 29,
          codeSha256: "deadbeef",
          lastUpdateStatus: "Successful",
        }),
      }),
      STACK_NAME,
      FUNCTION_NAME,
      UNBOUNDED,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.function).toEqual({
      runtime: "nodejs22.x",
      memorySize: 1024,
      timeout: 29,
      codeSha: "deadbeef",
      lastUpdateStatus: "Successful",
    });
  });

  it("answers the version each of live and preprod points at, by name", async () => {
    const result = await readStackInfo(
      fakeClient({
        getAlias: async (_functionName, aliasName) => ({
          functionVersion: aliasName === "live" ? "41" : "42",
        }),
      }),
      STACK_NAME,
      FUNCTION_NAME,
      UNBOUNDED,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.aliases).toEqual({ live: "41", preprod: "42" });
  });

  it("answers no-permission for just the section an AccessDeniedException hit, the rest still answered", async () => {
    const err = new Error("not authorized");
    err.name = "AccessDeniedException";
    const result = await readStackInfo(
      fakeClient({
        describeStack: async () => {
          throw err;
        },
        getFunctionConfiguration: async () => ({ runtime: "nodejs22.x" }),
      }),
      STACK_NAME,
      FUNCTION_NAME,
      UNBOUNDED,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.stack).toEqual({ ok: false, reason: "no-permission" });
    expect(result.function).toMatchObject({ runtime: "nodejs22.x" });
  });

  it("answers refused on any other error", async () => {
    const result = await readStackInfo(
      fakeClient({
        describeStackEvents: async () => {
          throw new Error("ResourceNotFoundException");
        },
      }),
      STACK_NAME,
      FUNCTION_NAME,
      UNBOUNDED,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.failedEvents).toEqual({ ok: false, reason: "refused" });
  });

  it("answers out-of-budget for every section when the AWS calls do not finish in time", async () => {
    const hangs: StackInfoClient = {
      describeStack: (_s, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
      describeStackEvents: (_s, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
      getFunctionConfiguration: (_f, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
      getAlias: (_f, _a, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
    };
    const result = await readStackInfo(
      hangs,
      STACK_NAME,
      FUNCTION_NAME,
      () => 5001, // remainingBudgetMs leaves 1ms after the 5000ms margin
    );
    expect(result).toEqual({
      ok: true,
      stack: { ok: false, reason: "out-of-budget" },
      failedEvents: { ok: false, reason: "out-of-budget" },
      function: { ok: false, reason: "out-of-budget" },
      aliases: { ok: false, reason: "out-of-budget" },
    });
  });
});
