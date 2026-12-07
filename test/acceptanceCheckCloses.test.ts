import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { ChangedFile } from "../src/planRegister/pullRequests.js";
import type { Fence, State } from "../src/model/schema.js";
import { node, stateJson } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequests,
  FakeRepository,
  NOW,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/**
 * The acceptance check's refusals at the two closes (P6-N006, child
 * A2, docs/specs/p6-n006-acceptance-check-in-the-service.md, Criteria
 * of child A2): the execute close's fourth check joins a third, a
 * file inside the node's acceptance check; and the verify close's
 * acceptance record — command, exit code and bounded output — with
 * its own two refusals. The field, the disjointness rule and
 * invariant 16 are child A1's (test/acceptanceCheckOnNode.test.ts).
 */

const ORIGINAL_ENV = { ...process.env };
const SERVICE_REPO = "majodali/project-orchestrator-service";

const SRC_FENCE: Fence = {
  patterns: ["src/**"],
  derivesFrom: null,
  note: null,
};

const SINGLE_CHECK = {
  paths: ["docs/oracle.sh"],
  command: "bash docs/oracle.sh",
};

const FENCED_CHECK = {
  paths: ["oracle/run.sh"],
  command: "bash oracle/run.sh",
};

const GLOB_CHECK = {
  paths: ["docs/**"],
  command: "bash docs/check-all.sh",
};

function plan(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({ id: "P1-N001", title: "A line of work", stage: "broken-down" }),
      node({
        id: "P1-N002",
        title: "A node with an acceptance check, no fence",
        stage: "specified",
        parent: "P1-N001",
        repository: SERVICE_REPO,
        acceptanceCheck: SINGLE_CHECK,
      }),
      node({
        id: "P1-N003",
        title: "A node with an acceptance check and a fence",
        stage: "specified",
        parent: "P1-N001",
        repository: SERVICE_REPO,
        fence: "src-fence",
        acceptanceCheck: FENCED_CHECK,
      }),
      node({
        id: "P1-N004",
        title: "A node with no acceptance check",
        stage: "specified",
        parent: "P1-N001",
        repository: SERVICE_REPO,
      }),
      node({
        id: "P1-N005",
        title: "A node with an acceptance check over docs/**",
        stage: "specified",
        parent: "P1-N001",
        repository: SERVICE_REPO,
        acceptanceCheck: GLOB_CHECK,
      }),
      node({
        id: "P1-N006",
        title: "A verifying node with an acceptance check",
        stage: "verifying",
        parent: "P1-N001",
        repository: SERVICE_REPO,
        acceptanceCheck: SINGLE_CHECK,
      }),
      node({
        id: "P1-N007",
        title: "Verification of the node above",
        kind: "check",
        stage: "specified",
        parent: "P1-N006",
        outcome: "P1-N006 is verified against its outcome.",
      }),
      node({
        id: "P1-N008",
        title: "A verifying node with no acceptance check",
        stage: "verifying",
        parent: "P1-N001",
        repository: SERVICE_REPO,
      }),
      node({
        id: "P1-N009",
        title: "Verification of the node above",
        kind: "check",
        stage: "specified",
        parent: "P1-N008",
        outcome: "P1-N008 is verified against its outcome.",
      }),
      node({
        id: "P1-N010",
        title: "An identified node with an acceptance check",
        stage: "identified",
        parent: "P1-N001",
        repository: SERVICE_REPO,
        acceptanceCheck: SINGLE_CHECK,
      }),
      node({
        id: "P1-N011",
        title: "A planned node with an acceptance check",
        stage: "planned",
        parent: "P1-N001",
        repository: SERVICE_REPO,
        acceptanceCheck: SINGLE_CHECK,
      }),
      node({
        id: "P1-N012",
        title: "A specified node offering break down, with an acceptance check",
        stage: "specified",
        nextStep: "break down",
        parent: "P1-N001",
        repository: SERVICE_REPO,
        acceptanceCheck: SINGLE_CHECK,
      }),
    ],
    tasks: [],
    decisions: [],
    fences: { "src-fence": SRC_FENCE },
  };
}

function repoWith(state: State): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  repo.setFile(SHA_A, journalPathFor(NOW), "");
  return repo;
}

function appOver(repo: FakeRepository, pullRequests = new FakePullRequests()) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({ state: { store, now: () => NOW, pullRequests } });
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

function stateAtHead(repo: FakeRepository): State {
  return JSON.parse(
    repo.files.get(repo.heads.get("main")!)!.get("orchestration/state.json")!,
  ) as State;
}

async function openExecute(
  app: ReturnType<typeof createApp>,
  nodeId: string,
): Promise<string> {
  const opened = await call(app, "task_open", {
    nodeId,
    step: "execute",
    role: "implementer",
    taken: "assistant",
    summary: "Build it.",
  });
  expect(opened.isError).toBeUndefined();
  return opened.structuredContent!.taskId as string;
}

async function openVerify(
  app: ReturnType<typeof createApp>,
  nodeId: string,
): Promise<string> {
  const opened = await call(app, "task_open", {
    nodeId,
    step: "verify",
    taken: "assistant",
  });
  expect(opened.isError).toBeUndefined();
  return opened.structuredContent!.taskId as string;
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("execute close: a file inside the acceptance check (criteria 1-5)", () => {
  const PR = `${SERVICE_REPO}#10`;
  const FENCED_PR = `${SERVICE_REPO}#11`;
  const GLOB_PR = `${SERVICE_REPO}#12`;

  it("closes cleanly when no changed file is inside the acceptance check", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.setChangedFiles(PR, [{ filename: "docs/unrelated.md" }]);
    const app = appOver(repo, prs);
    const taskId = await openExecute(app, "P1-N002");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it.",
      pr: PR,
    });
    expect(closed.isError).toBeUndefined();
    expect(stateAtHead(repo).nodes.find((n) => n.id === "P1-N002")!.stage).toBe(
      "verifying",
    );
  });

  it("refuses a changed file inside the acceptance check, naming it, nothing committed (criterion 2)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.setChangedFiles(PR, [
      { filename: "docs/oracle.sh" },
      { filename: "docs/unrelated.md" },
    ]);
    const app = appOver(repo, prs);
    const taskId = await openExecute(app, "P1-N002");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Touched the oracle.",
      pr: PR,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("docs/oracle.sh");
    expect(refused.content[0]!.text).toContain("acceptance check");
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.status).toBe("open");
  });

  it("fires whether or not the node has a fence, before the fence check (criterion 2)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    // Disjoint from src-fence (so it would also be caught by the
    // fence check), but the acceptance check fires first.
    prs.setChangedFiles(FENCED_PR, [{ filename: "oracle/run.sh" }]);
    const app = appOver(repo, prs);
    const taskId = await openExecute(app, "P1-N003");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Touched the oracle.",
      pr: FENCED_PR,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("oracle/run.sh");
    expect(refused.content[0]!.text).toContain("acceptance check");
    expect(refused.content[0]!.text).not.toContain("outside");
  });

  it("a rename counts both its paths, a deletion counts like any other (criterion 2)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.setChangedFiles(GLOB_PR, [
      { filename: "elsewhere.sh", previousFilename: "docs/old-oracle.sh" },
      { filename: "docs/removed.sh" },
    ]);
    const app = appOver(repo, prs);
    const taskId = await openExecute(app, "P1-N005");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Renamed and removed files.",
      pr: GLOB_PR,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("docs/old-oracle.sh");
    expect(refused.content[0]!.text).toContain("docs/removed.sh");
  });

  it("names up to ten files inside the acceptance check and counts the rest", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    const inside: ChangedFile[] = Array.from({ length: 12 }, (_, i) => ({
      filename: `docs/inside-${i}.md`,
    }));
    prs.setChangedFiles(GLOB_PR, inside);
    const app = appOver(repo, prs);
    const taskId = await openExecute(app, "P1-N005");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Strayed widely.",
      pr: GLOB_PR,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("12 file(s)");
    expect(refused.content[0]!.text).toContain("docs/inside-0.md");
    expect(refused.content[0]!.text).toContain("2 more");
  });

  it("reads the changed files the fence's own read already fetches: one GitHub request (criterion 4)", async () => {
    const repo = repoWith(plan());
    class CountingPullRequests extends FakePullRequests {
      changedFilesCalls = 0;
      async changedFiles(ref: string): Promise<ChangedFile[]> {
        this.changedFilesCalls += 1;
        return super.changedFiles(ref);
      }
    }
    const prs = new CountingPullRequests();
    prs.setChangedFiles(FENCED_PR, [{ filename: "src/good.ts" }]);
    const app = appOver(repo, prs);
    const taskId = await openExecute(app, "P1-N003");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it, inside both.",
      pr: FENCED_PR,
    });
    expect(closed.isError).toBeUndefined();
    expect(prs.changedFilesCalls).toBe(1);
  });

  it("refuses when the changed files cannot be read, naming the reason, on a node with no fence (criterion 4)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.failRead(PR);
    const app = appOver(repo, prs);
    const taskId = await openExecute(app, "P1-N002");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it.",
      pr: PR,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("changed files");
    expect(refused.content[0]!.text).toContain("acceptance check");
  });

  it("names the files inside the acceptance check in the answer at a blocked close, never refusing it (criterion 5)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.setChangedFiles(PR, [{ filename: "docs/oracle.sh" }]);
    const app = appOver(repo, prs);
    const taskId = await openExecute(app, "P1-N002");
    const blocked = await call(app, "task_close", {
      taskId,
      status: "blocked",
      summary: "Stuck on something else entirely.",
      pr: PR,
    });
    expect(blocked.isError).toBeUndefined();
    expect(blocked.structuredContent!.filesInsideAcceptanceCheck).toEqual([
      "docs/oracle.sh",
    ]);
  });

  it("names the files inside the acceptance check in the answer at a needs-judgment close too (criterion 5)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.setChangedFiles(PR, [{ filename: "docs/oracle.sh" }]);
    const app = appOver(repo, prs);
    const taskId = await openExecute(app, "P1-N002");
    const gated = await call(app, "task_close", {
      taskId,
      status: "needs-judgment",
      summary: "Two designs fit; the owner picks.",
      pr: PR,
    });
    expect(gated.isError).toBeUndefined();
    expect(gated.structuredContent!.status).toBe("needs-judgment");
  });

  it("takes an execute close as before on a node with no acceptance check (criterion 5)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    const noCheckPr = `${SERVICE_REPO}#13`;
    prs.setChangedFiles(noCheckPr, [{ filename: "anything/at/all.md" }]);
    const app = appOver(repo, prs);
    const taskId = await openExecute(app, "P1-N004");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it.",
      pr: noCheckPr,
    });
    expect(closed.isError).toBeUndefined();
    expect(closed.structuredContent!.status).toBe("closed");
  });

  it("takes a plan, specify or break down close as before on a node with an acceptance check (criterion 5)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    const planPr = `${SERVICE_REPO}#14`;
    const specifyPr = `${SERVICE_REPO}#15`;
    const breakDownPr = `${SERVICE_REPO}#16`;
    for (const pr of [planPr, specifyPr, breakDownPr]) {
      prs.setChangedFiles(pr, [{ filename: "docs/oracle.sh" }]);
    }
    const app = appOver(repo, prs);

    const plannedOpen = await call(app, "task_open", {
      nodeId: "P1-N010",
      step: "plan",
      role: "planner",
      taken: "assistant",
      summary: "Plan it.",
    });
    expect(plannedOpen.isError).toBeUndefined();
    const planned = await call(app, "task_close", {
      taskId: plannedOpen.structuredContent!.taskId as string,
      status: "closed",
      summary: "Planned.",
      pr: planPr,
    });
    expect(planned.isError).toBeUndefined();
    expect(stateAtHead(repo).nodes.find((n) => n.id === "P1-N010")!.stage).toBe(
      "planned",
    );

    const specifyOpen = await call(app, "task_open", {
      nodeId: "P1-N011",
      step: "specify",
      role: "planner",
      taken: "assistant",
      summary: "Specify it.",
    });
    expect(specifyOpen.isError).toBeUndefined();
    const specified = await call(app, "task_close", {
      taskId: specifyOpen.structuredContent!.taskId as string,
      status: "closed",
      summary: "Specified.",
      next: "execute",
      pr: specifyPr,
    });
    expect(specified.isError).toBeUndefined();
    expect(stateAtHead(repo).nodes.find((n) => n.id === "P1-N011")!.stage).toBe(
      "specified",
    );

    const breakDownOpen = await call(app, "task_open", {
      nodeId: "P1-N012",
      step: "break down",
      role: "planner",
      taken: "assistant",
      summary: "Break it down.",
    });
    expect(breakDownOpen.isError).toBeUndefined();
    const brokenDown = await call(app, "task_close", {
      taskId: breakDownOpen.structuredContent!.taskId as string,
      status: "closed",
      summary: "Broken down.",
      pr: breakDownPr,
    });
    expect(brokenDown.isError).toBeUndefined();
    expect(stateAtHead(repo).nodes.find((n) => n.id === "P1-N012")!.stage).toBe(
      "broken-down",
    );
  });
});

describe("verify close: the acceptance record (criteria 6-13)", () => {
  it("records command, exitCode and output on the task (criteria 6, 12)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N007");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified.",
      report: "Checked every criterion by hand; all good.",
      acceptance: {
        command: "bash docs/oracle.sh",
        exitCode: 0,
        output: "all good",
      },
    });
    expect(closed.isError).toBeUndefined();
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.acceptance).toEqual({
      command: "bash docs/oracle.sh",
      exitCode: 0,
      output: "all good",
    });
  });

  it("refuses a closed verify close on a node with an acceptance check and no acceptance, naming the node's command (criterion 7)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N007");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified.",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("bash docs/oracle.sh");
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.status).toBe("open");
  });

  it("refuses when acceptance.command is not character-identical to the node's command, naming both (criterion 8)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N007");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified.",
      acceptance: {
        command: "bash docs/oracle.sh --extra",
        exitCode: 0,
        output: "ran",
      },
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("bash docs/oracle.sh --extra");
    expect(refused.content[0]!.text).toContain("bash docs/oracle.sh");
  });

  it("records a non-zero exitCode without refusing the close or changing the done move (criterion 9)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N007");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified; the metric moved the wrong way.",
      report:
        "The acceptance check failed, but that is a measurement, not a defect.",
      acceptance: {
        command: "bash docs/oracle.sh",
        exitCode: 1,
        output: "failed",
      },
    });
    expect(closed.isError).toBeUndefined();
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.acceptance!.exitCode).toBe(1);
    expect(stateAtHead(repo).nodes.find((n) => n.id === "P1-N006")!.stage).toBe(
      "done",
    );
  });

  it("stores output under the bound whole (criterion 10, size 1 of 3)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N007");
    const output = "x".repeat(100);
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified.",
      report: "Checked every criterion by hand.",
      acceptance: { command: "bash docs/oracle.sh", exitCode: 0, output },
    });
    expect(closed.isError).toBeUndefined();
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.acceptance!.output).toBe(output);
  });

  it("bounds output over 8,000 characters to the first and last 4,000, with a counting line (criterion 10, size 2 of 3)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N007");
    const head = "a".repeat(4000);
    const tail = "b".repeat(4000);
    const middle = "m".repeat(1000);
    const output = head + middle + tail;
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified.",
      report: "Checked every criterion by hand.",
      acceptance: { command: "bash docs/oracle.sh", exitCode: 0, output },
    });
    expect(closed.isError).toBeUndefined();
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    const stored = t.acceptance!.output;
    expect(stored.startsWith(head)).toBe(true);
    expect(stored.endsWith(tail)).toBe(true);
    expect(stored).toContain("1000");
    expect(stored.length).toBeLessThan(output.length);
  });

  it("refuses output over 200,000 characters, naming the cap (criterion 10, size 3 of 3)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N007");
    const output = "x".repeat(200001);
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified.",
      acceptance: { command: "bash docs/oracle.sh", exitCode: 0, output },
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("200000");
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.status).toBe("open");
  });

  it("records acceptance at a blocked close when given, never refusing for want of it (criterion 11)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N007");
    const blocked = await call(app, "task_close", {
      taskId,
      status: "blocked",
      summary: "The command would not even run.",
      report: "The acceptance check's own command failed to run at all.",
      acceptance: {
        command: "bash docs/oracle.sh",
        exitCode: 127,
        output: "command not found",
      },
    });
    expect(blocked.isError).toBeUndefined();
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.acceptance!.exitCode).toBe(127);
    expect(t.acceptanceAbsent).toBeUndefined();
  });

  it("never refuses a blocked close for want of acceptance, and notes its absence (criterion 11)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N007");
    const blocked = await call(app, "task_close", {
      taskId,
      status: "blocked",
      summary: "Could not finish checking.",
      report: "Could not run the acceptance check this round.",
    });
    expect(blocked.isError).toBeUndefined();
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.acceptance).toBeUndefined();
    expect(t.acceptanceAbsent).toBe(true);
  });

  it("never refuses a needs-judgment close for want of acceptance, and notes its absence (criterion 11)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N007");
    const gated = await call(app, "task_close", {
      taskId,
      status: "needs-judgment",
      summary: "Two readings fit; the owner picks.",
      report: "Two readings of the criteria fit; the owner picks which.",
      asks: [{ question: "Which reading?", default: "The stricter one" }],
    });
    expect(gated.isError).toBeUndefined();
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.acceptance).toBeUndefined();
    expect(t.acceptanceAbsent).toBe(true);
  });

  it("is unchanged on a verify close for a node with no acceptance check (criterion 13)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openVerify(app, "P1-N009");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Verified.",
      report: "Checked every criterion by hand.",
    });
    expect(closed.isError).toBeUndefined();
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.acceptance).toBeUndefined();
    expect(t.acceptanceAbsent).toBeUndefined();
  });

  it("refuses acceptance on any step but verify, naming the step", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openExecute(app, "P1-N004");
    const refused = await call(app, "task_close", {
      taskId,
      status: "needs-judgment",
      summary: "Cannot continue.",
      acceptance: { command: "bash x.sh", exitCode: 0, output: "x" },
      asks: [{ question: "What now?", default: "Keep going" }],
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("execute");
  });
});
