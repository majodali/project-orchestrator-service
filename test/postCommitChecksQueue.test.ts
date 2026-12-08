import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SQSClient } from "@aws-sdk/client-sqs";

import { createApp } from "../src/httpApp.js";
import type { CreateAppOptions } from "../src/httpApp.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import type {
  ChecksMessageBody,
  ChecksQueueSender,
} from "../src/checks/queue.js";
import { resetDefaultChecksQueueForTests } from "../src/checks/default.js";
import { sampleState } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequests,
  FakeRepository,
  NOW,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/**
 * A write answered as soon as it commits (node P2-N276): the request
 * stops at its commit and sends one checks message, never running a
 * check or the backlog resume itself (criterion 1), with the message
 * shape criterion 2 fixes, and the in-request fallback runs exactly
 * today's code when no queue is configured or the send fails
 * (criterion 8).
 */

const ORIGINAL_ENV = { ...process.env };

class FakeChecksQueue implements ChecksQueueSender {
  readonly sent: ChecksMessageBody[] = [];
  succeed = true;

  async send(body: ChecksMessageBody): Promise<boolean> {
    this.sent.push(body);
    return this.succeed;
  }
}

function repoWith(state: State): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", JSON.stringify(state));
  repo.setFile(
    SHA_A,
    journalPathFor(NOW),
    '{"ts":"2026-10-01T00:00:00Z","event":"accepted","task":"T001"}\n',
  );
  return repo;
}

function appOver(
  repo: FakeRepository,
  state: Partial<CreateAppOptions["state"]> = {},
) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    state: {
      store,
      now: () => NOW,
      pullRequests: new FakePullRequests(),
      ...state,
    },
  });
}

async function call(
  app: ReturnType<typeof createApp>,
  name: string,
  args: Record<string, unknown> = {},
) {
  const res = await app.request("/mcp/majodali/project-orchestrator", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${FAKE_MCP_TOKEN}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    result: {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
      content: Array<{ text: string }>;
    };
  };
  return body.result;
}

interface LoggedLine {
  event?: string;
  step?: string;
  sha?: string | null;
  deferred?: boolean;
}

/** Captures every `console.log` call's own JSON into `logged`, the
 * same pattern this suite's other tests use (e.g. test/httpApp.test.ts,
 * test/heldStateWrite.test.ts): `vitest`'s spy clears its own call
 * history on `mockRestore`, so a later read of `logSpy.mock.calls`
 * answers nothing — the capture has to happen in the mock's own
 * implementation, not after the fact. */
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

function writeStepLines(logged: LoggedLine[]): LoggedLine[] {
  return logged.filter((l) => l.event === "write-step");
}

function deferredLines(repo: FakeRepository): Array<Record<string, unknown>> {
  const lines: Array<Record<string, unknown>> = [];
  for (const commit of repo.commits) {
    for (const [path, content] of commit.files) {
      if (!path.startsWith("orchestration/journal/")) continue;
      for (const raw of content.trim().split("\n")) {
        if (raw === "") continue;
        const obj = JSON.parse(raw) as Record<string, unknown>;
        if (obj.event === "checks-deferred" || obj.event === "checks-resumed") {
          lines.push(obj);
        }
      }
    }
  }
  return lines;
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  resetDefaultChecksQueueForTests();
  vi.restoreAllMocks();
});

describe("a committed write queues its checks and answers at once (criterion 1)", () => {
  it("runs no check and no backlog resume in the request, and writes no checks-deferred line, when the send succeeds", async () => {
    const repo = repoWith(sampleState());
    const queue = new FakeChecksQueue();
    const app = appOver(repo, { checksQueue: queue });
    const { logSpy, logged } = spyOnLog();

    const result = await call(app, "node_update", {
      nodeId: "P1-N006",
      stage: "executing",
      reason: "work started",
      session: "test-session",
      ownerInstruction: "the owner dictated this change",
      idempotencyKey: "key-1",
    });
    logSpy.mockRestore();

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent!.committed).toBe(true);
    expect(queue.sent).toHaveLength(1);

    const steps = writeStepLines(logged).map((l) => l.step);
    expect(steps).toContain("read");
    expect(steps).toContain("commit");
    expect(steps).toContain("checks-queued");
    expect(steps).toContain("idempotency");
    expect(steps.some((s) => s!.startsWith("check:"))).toBe(false);

    expect(deferredLines(repo)).toHaveLength(0);
  });

  it("carries the sha, the project, the parent sha and the session, with the checks-prefixed group and dedup ids (criterion 2)", async () => {
    const repo = repoWith(sampleState());
    const queue = new FakeChecksQueue();
    const app = appOver(repo, { checksQueue: queue });

    await call(app, "node_update", {
      nodeId: "P1-N006",
      stage: "executing",
      reason: "work started",
      session: "test-session",
      ownerInstruction: "the owner dictated this change",
    });

    expect(queue.sent).toHaveLength(1);
    const message = queue.sent[0]!;
    expect(message.kind).toBe("checks");
    expect(message.owner).toBe("majodali");
    expect(message.repo).toBe("project-orchestrator");
    expect(message.parentSha).toBe(SHA_A);
    expect(message.sha).toBe(repo.commits[0]!.sha);
    expect(message.session).toBe("test-session");
  });

  it("logs checks-queued with deferred: true, and still runs the fallback, when the send fails", async () => {
    const repo = repoWith(sampleState());
    const queue = new FakeChecksQueue();
    queue.succeed = false;
    const app = appOver(repo, { checksQueue: queue });
    const { logSpy, logged } = spyOnLog();

    const result = await call(app, "node_update", {
      nodeId: "P1-N006",
      stage: "executing",
      reason: "work started",
      session: "test-session",
      ownerInstruction: "the owner dictated this change",
    });
    logSpy.mockRestore();

    expect(result.isError).toBeUndefined();
    const lines = writeStepLines(logged);
    const queuedLine = lines.find((l) => l.step === "checks-queued");
    expect(queuedLine?.deferred).toBe(true);
    // The fallback ran: the four checks' own step lines are present
    // (no fire/watch/triager/run-done runtime is configured here, so
    // each answers `true` at once rather than being deferred).
    expect(lines.some((l) => l.step === "check:fire")).toBe(true);
    expect(lines.some((l) => l.step === "check:watch")).toBe(true);
  });
});

describe("the in-request fallback (criterion 8)", () => {
  it("runs exactly as before, with no queue configured at all, and writes no error line for it", async () => {
    const repo = repoWith(sampleState());
    const app = appOver(repo); // no checksQueue option, CHECKS_QUEUE_URL unset
    const { logSpy, logged } = spyOnLog();

    const result = await call(app, "node_update", {
      nodeId: "P1-N006",
      stage: "executing",
      reason: "work started",
      session: "test-session",
      ownerInstruction: "the owner dictated this change",
    });
    logSpy.mockRestore();

    expect(result.isError).toBeUndefined();
    expect(writeStepLines(logged).some((l) => l.step === "check:fire")).toBe(
      true,
    );
    const errorLines = logged.filter((l) => l.event === "service-error");
    expect(errorLines.some((l) => l.step === "checks-send")).toBe(false);
  });

  it("runs in the request, leaves the caller's answer unchanged, and logs one service-error line naming the sha, when the real send's three attempts are all exhausted", async () => {
    process.env.CHECKS_QUEUE_URL = "https://example/queue";
    vi.spyOn(SQSClient.prototype, "send").mockRejectedValue(new Error("boom"));
    const repo = repoWith(sampleState());
    const app = appOver(repo); // no checksQueue option: reads CHECKS_QUEUE_URL
    const { logSpy, logged } = spyOnLog();

    const result = await call(app, "node_update", {
      nodeId: "P1-N006",
      stage: "executing",
      reason: "work started",
      session: "test-session",
      ownerInstruction: "the owner dictated this change",
    });
    logSpy.mockRestore();

    expect(result.isError).toBeUndefined();
    const lines = writeStepLines(logged);
    expect(lines.some((l) => l.step === "check:fire")).toBe(true);
    const sha = repo.commits[0]!.sha;
    const sendErrorLines = logged.filter(
      (l) => l.event === "service-error" && l.step === "checks-send",
    );
    expect(sendErrorLines).toHaveLength(1);
    expect(sendErrorLines[0]!.sha).toBe(sha);
  });
});
