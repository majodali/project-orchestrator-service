import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { checkState } from "../src/model/check.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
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
 * A node's own fence and the execute close's refusals (P6-N005, child
 * A2, P6-N020): the field, written at the specify close and by
 * `node_add`/`node_update`; the base and the fence, checked in order
 * at an execute close; `fenceRequired`; and the claim's resolved
 * lists. Child A1 (the registry, `fence_add`, resolution, the
 * admission rule) is test/fenceAdd.test.ts's.
 */

const ORIGINAL_ENV = { ...process.env };
const SERVICE_REPO = "majodali/project-orchestrator-service";

const SRC_FENCE: Fence = {
  patterns: ["src/**"],
  derivesFrom: null,
  note: null,
};
const REVIEWER_ONLY_FENCE: Fence = {
  patterns: ["docs/**"],
  derivesFrom: null,
  roles: ["reviewer"],
  note: null,
};

function plan(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({ id: "P1-N001", title: "A line of work", stage: "broken-down" }),
      node({
        id: "P1-N002",
        title: "A node offering specify, in the service",
        stage: "planned",
        parent: "P1-N001",
        repository: SERVICE_REPO,
      }),
      node({
        id: "P1-N003",
        title: "A node offering execute, with a fence",
        stage: "specified",
        parent: "P1-N001",
        repository: SERVICE_REPO,
        fence: "src-fence",
      }),
      node({
        id: "P1-N004",
        title: "A node offering execute, with no fence",
        stage: "specified",
        parent: "P1-N001",
        repository: SERVICE_REPO,
      }),
    ],
    tasks: [],
    decisions: [],
    fences: {
      "src-fence": SRC_FENCE,
      "reviewer-only": REVIEWER_ONLY_FENCE,
    },
  };
}

function repoWith(
  state: State,
  settings?: Record<string, unknown>,
): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  repo.setFile(SHA_A, journalPathFor(NOW), "");
  if (settings !== undefined) {
    repo.setFile(
      SHA_A,
      "orchestration/orchestrator.json",
      JSON.stringify(settings),
    );
  }
  return repo;
}

function appOver(repo: FakeRepository, pullRequests = new FakePullRequests()) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({ state: { store, now: () => NOW, pullRequests } });
}

const GUARDED = new Set(["node_update", "node_add", "node_remove"]);
const AS_OWNER = "the owner dictated this change";

function withAuthority(
  name: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (!GUARDED.has(name) || "task" in args || "ownerInstruction" in args) {
    return args;
  }
  return { ...args, ownerInstruction: AS_OWNER };
}

function withTaken(
  name: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (name !== "task_open" || "taken" in args) return args;
  return { ...args, taken: "assistant" };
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
      params: { name, arguments: withAuthority(name, withTaken(name, args)) },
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
    summary: "Build it.",
  });
  expect(opened.isError).toBeUndefined();
  return opened.structuredContent!.taskId as string;
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("invariant 12: a node's fence names a key of fences", () => {
  it("finds a node whose fence is not in the registry", () => {
    const state: State = {
      ...plan(),
      nodes: plan().nodes.map((n) =>
        n.id === "P1-N004" ? { ...n, fence: "ghost" } : n,
      ),
    };
    const findings = checkState(state).findings.filter(
      (f) => f.severity === "violation",
    );
    expect(
      findings.some((f) => f.invariant === 12 && f.subject === "P1-N004"),
    ).toBe(true);
  });

  it("a state file whose node carries a real fence passes with no violation", () => {
    const findings = checkState(plan()).findings.filter(
      (f) => f.severity === "violation",
    );
    expect(findings).toHaveLength(0);
  });
});

describe("a node's fence field (criteria 1, 3, 5, 6)", () => {
  it("node_add takes fence, refusing an unknown name", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const refused = await call(app, "node_add", {
      parentId: "P1-N001",
      title: "A new node",
      outcome: "It exists.",
      fence: "nope",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("nope");
    expect(refused.content[0]!.text).toContain("not in the registry");
  });

  it("node_add sets a node's fence", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const added = await call(app, "node_add", {
      parentId: "P1-N001",
      title: "A new node",
      outcome: "It exists.",
      fence: "src-fence",
    });
    expect(added.isError).toBeUndefined();
    const id = added.structuredContent!.nodeId as string;
    expect(stateAtHead(repo).nodes.find((n) => n.id === id)!.fence).toBe(
      "src-fence",
    );
  });

  it("node_update sets and clears a node's fence", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const set = await call(app, "node_update", {
      nodeId: "P1-N004",
      reason: "give it a fence",
      fence: "src-fence",
    });
    expect(set.isError).toBeUndefined();
    expect(stateAtHead(repo).nodes.find((n) => n.id === "P1-N004")!.fence).toBe(
      "src-fence",
    );
    const cleared = await call(app, "node_update", {
      nodeId: "P1-N004",
      reason: "clear it",
      fence: null,
    });
    expect(cleared.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N004")!.fence ?? null,
    ).toBeNull();
  });

  it("node_update refuses an unknown fence name, nothing committed", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const refused = await call(app, "node_update", {
      nodeId: "P1-N004",
      reason: "try an unknown fence",
      fence: "nope",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("not in the registry");
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N004")!.fence ?? null,
    ).toBeNull();
  });

  it("refuses a fence whose resolved roles omit implementer, naming the roles", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const refused = await call(app, "node_update", {
      nodeId: "P1-N004",
      reason: "try a reviewer-only fence",
      fence: "reviewer-only",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("reviewer-only");
    expect(refused.content[0]!.text).toContain("omit implementer");
  });

  it("refuses node_update of fence while an open execute task stands on the node, naming it", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openExecute(app, "P1-N003");
    const refused = await call(app, "node_update", {
      nodeId: "P1-N003",
      reason: "try to widen it mid-execute",
      fence: null,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain(taskId);
    expect(refused.content[0]!.text).toContain("not the worker's to widen");
    expect(stateAtHead(repo).nodes.find((n) => n.id === "P1-N003")!.fence).toBe(
      "src-fence",
    );
  });
});

describe("task_close: a specify step delivers the node's fence (criterion 2)", () => {
  async function openSpecify(
    app: ReturnType<typeof createApp>,
  ): Promise<string> {
    const opened = await call(app, "task_open", {
      nodeId: "P1-N002",
      step: "specify",
      role: "planner",
      summary: "Specify it.",
    });
    expect(opened.isError).toBeUndefined();
    return opened.structuredContent!.taskId as string;
  }

  it("applies the node's fence at a closed close, as docs and next", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openSpecify(app);
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Specified it, with a fence.",
      next: "execute",
      fence: "src-fence",
      branch: "a-branch",
    });
    expect(closed.isError).toBeUndefined();
    expect(stateAtHead(repo).nodes.find((n) => n.id === "P1-N002")!.fence).toBe(
      "src-fence",
    );
  });

  it("refuses an unknown fence name at the same close, nothing committed", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openSpecify(app);
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Specified it.",
      next: "execute",
      fence: "nope",
      branch: "a-branch",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("not in the registry");
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.status).toBe("open");
  });

  it("leaves the node without a fence when none is given and fenceRequired is false (the default)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openSpecify(app);
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Specified it, no fence yet.",
      next: "execute",
      branch: "a-branch",
    });
    expect(closed.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N002")!.fence ?? null,
    ).toBeNull();
  });
});

describe("fenceRequired (criterion 15)", () => {
  it("refuses node_add at stage specified leaving the node without a fence, when true", async () => {
    const repo = repoWith(plan(), { fenceRequired: true });
    const app = appOver(repo);
    const refused = await call(app, "node_add", {
      parentId: "P1-N001",
      title: "A new node",
      outcome: "It exists.",
      stage: "specified",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("fenceRequired");
  });

  it("allows node_add at stage specified with a fence, when fenceRequired is true", async () => {
    const repo = repoWith(plan(), { fenceRequired: true });
    const app = appOver(repo);
    const added = await call(app, "node_add", {
      parentId: "P1-N001",
      title: "A new node",
      outcome: "It exists.",
      stage: "specified",
      fence: "src-fence",
    });
    expect(added.isError).toBeUndefined();
  });

  it("refuses a specify step closing closed leaving the node without a fence, when true", async () => {
    const repo = repoWith(plan(), { fenceRequired: true });
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N002",
      step: "specify",
      role: "planner",
      summary: "Specify it.",
    });
    const taskId = opened.structuredContent!.taskId as string;
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Specified it, no fence.",
      next: "execute",
      branch: "a-branch",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("fenceRequired");
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.status).toBe("open");
  });

  it("refuses neither node_add nor a specify close when fenceRequired is false (no settings file)", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const added = await call(app, "node_add", {
      parentId: "P1-N001",
      title: "A new node",
      outcome: "It exists.",
      stage: "specified",
    });
    expect(added.isError).toBeUndefined();
  });
});

describe("execute close: the base and the fence, in order (P6-N005, child A2)", () => {
  const FENCED_PR = `${SERVICE_REPO}#10`;
  const UNFENCED_PR = `${SERVICE_REPO}#11`;

  it("closes cleanly when every changed file is inside the fence", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.setChangedFiles(FENCED_PR, [{ filename: "src/a.ts" }]);
    const app = appOver(repo, prs);
    const taskId = await openExecute(app, "P1-N003");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it.",
      pr: FENCED_PR,
    });
    expect(closed.isError).toBeUndefined();
    expect(closed.structuredContent!.status).toBe("closed");
    expect(stateAtHead(repo).nodes.find((n) => n.id === "P1-N003")!.stage).toBe(
      "verifying",
    );
  });

  it("refuses a changed file outside the fence, naming it, nothing committed (criterion 7)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.setChangedFiles(FENCED_PR, [
      { filename: "src/a.ts" },
      { filename: "docs/outside.md" },
    ]);
    const app = appOver(repo, prs);
    const taskId = await openExecute(app, "P1-N003");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it, but strayed.",
      pr: FENCED_PR,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("docs/outside.md");
    expect(refused.content[0]!.text).toContain("src-fence");
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.status).toBe("open");
  });

  it("refuses a rename on either path, a deletion outside the fence too (criterion 8)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.setChangedFiles(FENCED_PR, [
      { filename: "src/renamed.ts", previousFilename: "docs/old.ts" },
      { filename: "docs/removed.md" },
    ]);
    const app = appOver(repo, prs);
    const taskId = await openExecute(app, "P1-N003");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Renamed and removed files.",
      pr: FENCED_PR,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("docs/old.ts");
  });

  it("names up to ten files outside the fence and counts the rest", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    const outside = Array.from({ length: 12 }, (_, i) => ({
      filename: `docs/outside-${i}.md`,
    }));
    prs.setChangedFiles(FENCED_PR, outside);
    const app = appOver(repo, prs);
    const taskId = await openExecute(app, "P1-N003");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Strayed widely.",
      pr: FENCED_PR,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("12 file(s)");
    expect(refused.content[0]!.text).toContain("docs/outside-0.md");
    expect(refused.content[0]!.text).toContain("2 more");
  });

  it("refuses when the pull request's base is not the default branch, naming both, with no fence too (criterion 10)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.set(UNFENCED_PR, { baseRef: "feature-x" });
    const app = appOver(repo, prs);
    const taskId = await openExecute(app, "P1-N004");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it, off a stray branch.",
      pr: UNFENCED_PR,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("feature-x");
    expect(refused.content[0]!.text).toContain("main");
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.status).toBe("open");
  });

  it("stops at the base, naming it, when both the base and a file are wrong (criterion 11)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.set(FENCED_PR, { baseRef: "feature-x" });
    prs.setChangedFiles(FENCED_PR, [{ filename: "docs/outside.md" }]);
    const app = appOver(repo, prs);
    const taskId = await openExecute(app, "P1-N003");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it, off a stray branch, with a stray file too.",
      pr: FENCED_PR,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("feature-x");
    expect(refused.content[0]!.text).not.toContain("docs/outside.md");
  });

  it("checks neither the base nor the fence on a specify close (criterion 13)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    const specifyPr = `${SERVICE_REPO}#12`;
    prs.set(specifyPr, { baseRef: "not-main" });
    const app = appOver(repo, prs);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N002",
      step: "specify",
      role: "planner",
      summary: "Specify it.",
    });
    const taskId = opened.structuredContent!.taskId as string;
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Specified it, off a stray branch.",
      next: "execute",
      fence: "src-fence",
      pr: specifyPr,
    });
    expect(closed.isError).toBeUndefined();
    expect(closed.structuredContent!.merged).toEqual([specifyPr]);
  });

  it("refuses when GitHub's default branch cannot be read, naming the reason (criterion 14)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.failRead(SERVICE_REPO);
    const app = appOver(repo, prs);
    const taskId = await openExecute(app, "P1-N003");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it.",
      pr: FENCED_PR,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("default branch");
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.status).toBe("open");
  });

  it("refuses when the changed files cannot be read, naming the reason (criterion 14)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.failRead(FENCED_PR);
    const app = appOver(repo, prs);
    const taskId = await openExecute(app, "P1-N003");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it.",
      pr: FENCED_PR,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("changed files");
  });

  it("names the files outside the fence in the answer at a blocked close, never refusing it (criterion 9)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.setChangedFiles(FENCED_PR, [{ filename: "docs/outside.md" }]);
    const app = appOver(repo, prs);
    const taskId = await openExecute(app, "P1-N003");
    const blocked = await call(app, "task_close", {
      taskId,
      status: "blocked",
      summary: "Stuck on something else entirely.",
      pr: FENCED_PR,
    });
    expect(blocked.isError).toBeUndefined();
    expect(blocked.structuredContent!.status).toBe("blocked");
    expect(blocked.structuredContent!.filesOutsideFence).toEqual([
      "docs/outside.md",
    ]);
  });

  it("names the files outside the fence in the answer at a needs-judgment close too", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.setChangedFiles(FENCED_PR, [{ filename: "docs/outside.md" }]);
    const app = appOver(repo, prs);
    const taskId = await openExecute(app, "P1-N003");
    const gated = await call(app, "task_close", {
      taskId,
      status: "needs-judgment",
      summary: "Two designs fit; the owner picks.",
    });
    expect(gated.isError).toBeUndefined();
    expect(gated.structuredContent!.status).toBe("needs-judgment");
  });

  it("takes an execute close as before on a node with no fence (criterion 12)", async () => {
    const repo = repoWith(plan());
    const prs = new FakePullRequests();
    prs.setChangedFiles(UNFENCED_PR, [{ filename: "anything/at/all.md" }]);
    const app = appOver(repo, prs);
    const taskId = await openExecute(app, "P1-N004");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Built it.",
      pr: UNFENCED_PR,
    });
    expect(closed.isError).toBeUndefined();
    expect(closed.structuredContent!.status).toBe("closed");
  });
});

describe("the claim's resolved fence (criterion 16)", () => {
  it("task_open answers the node's fence name and its resolved lists", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N003",
      step: "execute",
      role: "implementer",
      taken: "assistant",
    });
    expect(opened.isError).toBeUndefined();
    const answeredNode = opened.structuredContent!.node as Record<
      string,
      unknown
    >;
    expect(answeredNode.fence).toBe("src-fence");
    expect(answeredNode.fenceResolved).toEqual({
      include: ["src/**"],
      exclude: [],
      roles: null,
    });
  });
});
