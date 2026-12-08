import { afterEach, describe, expect, it, vi } from "vitest";
import { SQSClient } from "@aws-sdk/client-sqs";

import {
  deduplicationId,
  groupId,
  SqsChecksQueue,
  type ChecksMessageBody,
} from "../src/checks/queue.js";
import { SqsMirrorQueue } from "../src/heldState/mirrorQueue.js";

/**
 * The checks queue's send side, directly (node P2-N276, criterion 2):
 * `src/checks/queue.ts` had no test of its own before this node's
 * rework — every assertion elsewhere used `ChecksMessageBody`, the
 * send side's own interface, never the `SendMessageCommand` a real
 * send constructs. These tests exercise `SqsChecksQueue` itself,
 * mocking only `SQSClient.prototype.send` (the one network call),
 * and guard that the mirror's own queue (`src/heldState/mirrorQueue.ts`)
 * keeps its bare-project group id, unaffected by the checks-prefixed
 * one this node adds.
 */

interface LoggedLine {
  event?: string;
  step?: string;
  sha?: string | null;
}

function spyOnLog(): {
  logSpy: ReturnType<typeof vi.spyOn>;
  logged: LoggedLine[];
} {
  const logged: LoggedLine[] = [];
  const logSpy = vi.spyOn(console, "log").mockImplementation((line) => {
    try {
      logged.push(JSON.parse(String(line)) as LoggedLine);
    } catch {
      // Not every console.log call is this service's own JSON line.
    }
  });
  return { logSpy, logged };
}

function commandInput(call: unknown): Record<string, unknown> {
  return (call as { input: Record<string, unknown> }).input;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("groupId and deduplicationId (criterion 2)", () => {
  it("prefix the project with checks#, distinct from the mirror's bare project id", () => {
    expect(groupId("majodali", "project-orchestrator")).toBe(
      "checks#majodali/project-orchestrator",
    );
    expect(deduplicationId("majodali", "project-orchestrator", "abc123")).toBe(
      "checks#majodali/project-orchestrator#abc123",
    );
  });
});

describe("SqsChecksQueue.send (criterion 2)", () => {
  it("sends one message with the checks-prefixed group and dedup ids", async () => {
    const sendSpy = vi
      .spyOn(SQSClient.prototype, "send")
      .mockResolvedValue({} as never);

    const queue = new SqsChecksQueue("https://example/queue", "us-east-1");
    const body: ChecksMessageBody = {
      kind: "checks",
      owner: "majodali",
      repo: "project-orchestrator",
      sha: "abc123",
      parentSha: "def456",
      session: "test-session",
    };

    const ok = await queue.send(body);

    expect(ok).toBe(true);
    expect(sendSpy).toHaveBeenCalledTimes(1);
    const input = commandInput(sendSpy.mock.calls[0]![0]);
    expect(input.QueueUrl).toBe("https://example/queue");
    expect(input.MessageGroupId).toBe("checks#majodali/project-orchestrator");
    expect(input.MessageDeduplicationId).toBe(
      "checks#majodali/project-orchestrator#abc123",
    );
    expect(JSON.parse(input.MessageBody as string)).toEqual(body);
  });

  it("retries three times inside one second, then returns false and logs one service-error line naming the sha, when every attempt fails (criterion 8)", async () => {
    const sendSpy = vi
      .spyOn(SQSClient.prototype, "send")
      .mockRejectedValue(new Error("boom"));
    const { logSpy, logged } = spyOnLog();

    const queue = new SqsChecksQueue("https://example/queue", "us-east-1");
    const ok = await queue.send({
      kind: "checks",
      owner: "majodali",
      repo: "project-orchestrator",
      sha: "abc123",
      parentSha: "def456",
      session: null,
    });
    logSpy.mockRestore();

    expect(ok).toBe(false);
    expect(sendSpy).toHaveBeenCalledTimes(3);
    const errorLines = logged.filter((l) => l.event === "service-error");
    expect(errorLines).toHaveLength(1);
    expect(errorLines[0]!.step).toBe("checks-send");
    expect(errorLines[0]!.sha).toBe("abc123");
  });
});

describe("the mirror's own queue is unaffected (criterion 2)", () => {
  it("keeps MessageGroupId and MessageDeduplicationId as the bare project, not the checks# prefix", async () => {
    const sendSpy = vi
      .spyOn(SQSClient.prototype, "send")
      .mockResolvedValue({} as never);

    const mirror = new SqsMirrorQueue(
      "https://example/mirror-queue",
      "us-east-1",
    );
    await mirror.enqueue("majodali", "project-orchestrator", 7);

    expect(sendSpy).toHaveBeenCalledTimes(1);
    const input = commandInput(sendSpy.mock.calls[0]![0]);
    expect(input.MessageGroupId).toBe("majodali/project-orchestrator");
    expect(input.MessageDeduplicationId).toBe(
      "majodali/project-orchestrator#7",
    );
  });
});
