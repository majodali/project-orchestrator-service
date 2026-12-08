import { describe, expect, it, vi } from "vitest";

import {
  appendServiceErrorJournalLine,
  logServiceError,
  logWriteStep,
  recordServiceError,
} from "../src/model/writeLog.js";
import {
  getRequestScope,
  runWithRequestScope,
} from "../src/model/requestScope.js";

function loggedLines(fn: () => void): unknown[] {
  const logged: unknown[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((line) => {
    logged.push(JSON.parse(String(line)));
  });
  try {
    fn();
  } finally {
    spy.mockRestore();
  }
  return logged;
}

describe("logWriteStep (node P2-N266, specification §2 and §3)", () => {
  it("carries the request scope's requestId, project and place alongside the step fields", () => {
    const lines = loggedLines(() => {
      runWithRequestScope(
        { requestId: "req-1", project: "owner/repo", place: "task_open" },
        async () => {
          logWriteStep("commit", 12.6, { sha: "abc", node: "P1-N001" });
        },
      );
    });
    expect(lines).toEqual([
      {
        event: "write-step",
        requestId: "req-1",
        project: "owner/repo",
        place: "task_open",
        step: "commit",
        ms: 13,
        sha: "abc",
        node: "P1-N001",
        task: undefined,
        deferred: undefined,
      },
    ]);
  });

  it("answers null requestId, project and place with no ambient scope", () => {
    const lines = loggedLines(() => logWriteStep("read", 1));
    expect(lines[0]).toMatchObject({
      requestId: null,
      project: null,
      place: null,
    });
  });

  it("drops any key a caller's fields object carries beyond the §2 envelope", () => {
    const lines = loggedLines(() =>
      logWriteStep("commit", 0, {
        sha: "abc",
        // @ts-expect-error — exactly the extra-key case this test covers.
        secret: "should never appear",
      }),
    );
    // `node`, `task` and `deferred` are left out (undefined), as they
    // were not given; `secret` never reaches the line at all, since
    // it is never one of the named fields `logWriteStep` constructs.
    expect(Object.keys(lines[0] as object).sort()).toEqual(
      ["event", "ms", "place", "project", "requestId", "sha", "step"].sort(),
    );
  });
});

describe("logServiceError (node P2-N266, criteria 1 and 2)", () => {
  it("carries exactly the §2 envelope, dropping any other key, class and message included", () => {
    const lines = loggedLines(() =>
      logServiceError(
        "watch-check",
        new TypeError("boom"),
        // @ts-expect-error — exactly the extra-key case this test covers.
        { sha: "abc", node: "P1-N001", task: "T001", secret: "nope" },
      ),
    );
    expect(lines).toEqual([
      {
        event: "service-error",
        requestId: null,
        project: null,
        place: null,
        step: "watch-check",
        class: "TypeError",
        message: "boom",
        ms: 0,
        sha: "abc",
        node: "P1-N001",
        task: "T001",
      },
    ]);
  });

  it("answers class Error and the string itself for a non-Error throw", () => {
    const lines = loggedLines(() => logServiceError("step", "a plain string"));
    expect(lines[0]).toMatchObject({
      class: "Error",
      message: "a plain string",
    });
  });

  it("cuts the message at 500 characters", () => {
    const long = "x".repeat(600);
    const lines = loggedLines(() => logServiceError("step", new Error(long)));
    expect((lines[0] as { message: string }).message).toHaveLength(500);
  });

  it("never carries a request body, a header or process.env — only the error's own message", () => {
    process.env.MCP_AUTH_TOKEN_TEST_CANARY = "super-secret-token-value";
    try {
      const lines = loggedLines(() =>
        logServiceError("step", new Error("plain failure, nothing attached")),
      );
      expect(JSON.stringify(lines[0])).not.toContain(
        "super-secret-token-value",
      );
    } finally {
      delete process.env.MCP_AUTH_TOKEN_TEST_CANARY;
    }
  });

  it("prefers fields over the ambient scope for project and place", () => {
    const lines = loggedLines(() => {
      runWithRequestScope(
        { requestId: "req-1", project: "scope/owner", place: "scope-place" },
        async () => {
          logServiceError("step", new Error("x"), {
            project: "field/owner",
            place: "field-place",
          });
        },
      );
    });
    expect(lines[0]).toMatchObject({
      requestId: "req-1",
      project: "field/owner",
      place: "field-place",
    });
  });
});

describe("appendServiceErrorJournalLine and recordServiceError (criterion 3)", () => {
  it("appends one journal line carrying ts and the §2 envelope", async () => {
    const calls: Array<{ message: string; line: string }> = [];
    const appendJournalLine = async (
      message: string,
      buildLine: () => string,
    ): Promise<void> => {
      calls.push({ message, line: buildLine() });
    };

    await appendServiceErrorJournalLine(
      appendJournalLine,
      "watch-check",
      new Error("boom"),
      { node: "P1-N001" },
      () => new Date("2026-12-08T03:00:00.000Z"),
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]!.message).toBe("service error recorded (watch-check)");
    expect(JSON.parse(calls[0]!.line)).toEqual({
      ts: "2026-12-08T03:00:00Z",
      event: "service-error",
      requestId: null,
      project: null,
      place: null,
      step: "watch-check",
      class: "Error",
      message: "boom",
      ms: 0,
      sha: undefined,
      node: "P1-N001",
      task: undefined,
    });
  });

  it("writes no state file, only the journal line, through whatever appendJournalLine the caller gives", async () => {
    const calls: string[] = [];
    await appendServiceErrorJournalLine(
      async (message) => {
        calls.push(message);
      },
      "step",
      new Error("x"),
    );
    expect(calls).toEqual(["service error recorded (step)"]);
  });

  it("logs its own failure with step journal-append, never raising it (the caller's answer is unchanged)", async () => {
    const logged: unknown[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((line) => {
      logged.push(JSON.parse(String(line)));
    });
    try {
      await expect(
        appendServiceErrorJournalLine(
          async () => {
            throw new Error("git is down");
          },
          "watch-check",
          new Error("boom"),
        ),
      ).resolves.toBeUndefined();
    } finally {
      spy.mockRestore();
    }
    expect(logged).toContainEqual(
      expect.objectContaining({
        event: "service-error",
        step: "journal-append",
        message: "git is down",
      }),
    );
  });

  it("a no-op with no appendJournalLine at all", async () => {
    await expect(
      appendServiceErrorJournalLine(undefined, "step", new Error("x")),
    ).resolves.toBeUndefined();
  });

  it("recordServiceError logs and journals in one call", async () => {
    const journalLines: string[] = [];
    const logged: unknown[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((line) => {
      logged.push(JSON.parse(String(line)));
    });
    try {
      await recordServiceError(
        async (_message, buildLine) => {
          journalLines.push(buildLine());
        },
        "fire-check",
        new Error("down"),
        { node: "P2-N001" },
      );
    } finally {
      spy.mockRestore();
    }
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({
      event: "service-error",
      step: "fire-check",
      node: "P2-N001",
    });
    expect(journalLines).toHaveLength(1);
    expect(JSON.parse(journalLines[0]!)).toMatchObject({
      event: "service-error",
      step: "fire-check",
    });
  });
});

describe("the ambient request scope (./requestScope.ts)", () => {
  it("is mutable within one run: a later write to the same object is read by a later call", async () => {
    await runWithRequestScope(
      { requestId: "r1", project: null, place: null },
      async () => {
        expect(getRequestScope().project).toBeNull();
        getRequestScope().project = "owner/repo";
        const lines = loggedLines(() =>
          logServiceError("step", new Error("x")),
        );
        expect(lines[0]).toMatchObject({
          project: "owner/repo",
          requestId: "r1",
        });
      },
    );
  });

  it("answers all-null fields outside any runWithRequestScope", () => {
    expect(getRequestScope()).toEqual({
      requestId: null,
      project: null,
      place: null,
    });
  });
});
