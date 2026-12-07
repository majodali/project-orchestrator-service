import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { checkState, disjointnessFailure } from "../src/model/check.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import {
  acceptanceCheckPathProblem,
  acceptanceCheckSchema,
} from "../src/model/schema.js";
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
 * A node's acceptance check and the disjointness rule (P6-N006, child
 * A1, docs/specs/p6-n006-acceptance-check-in-the-service.md, Criteria
 * of child A1): the field, written at the specify close and by
 * `node_add`/`node_update`; the rule that admits it only when every
 * path is provably disjoint from the node's fence; and invariant 16.
 * The execute and verify close checks against it are child A2's.
 */

const ORIGINAL_ENV = { ...process.env };
const SERVICE_REPO = "majodali/project-orchestrator-service";

const SRC_FENCE: Fence = {
  patterns: ["src/**"],
  derivesFrom: null,
  note: null,
};
const DOCS_MD_FENCE: Fence = {
  patterns: ["docs/*.md"],
  derivesFrom: null,
  note: null,
};
const DOCS_EXCLUDE_FENCE: Fence = {
  patterns: ["docs/**", "!docs/generated/**"],
  derivesFrom: null,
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
        title: "A node offering execute, with a source fence",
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
      node({
        id: "P1-N005",
        title: "A node offering execute, with a docs-markdown fence",
        stage: "specified",
        parent: "P1-N001",
        repository: SERVICE_REPO,
        fence: "docs-md-fence",
      }),
      node({
        id: "P1-N006",
        title: "A node offering execute, with a docs fence excluding generated",
        stage: "specified",
        parent: "P1-N001",
        repository: SERVICE_REPO,
        fence: "docs-exclude-fence",
      }),
    ],
    tasks: [],
    decisions: [],
    fences: {
      "src-fence": SRC_FENCE,
      "docs-md-fence": DOCS_MD_FENCE,
      "docs-exclude-fence": DOCS_EXCLUDE_FENCE,
    },
  };
}

function repoWith(state: State): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  repo.setFile(SHA_A, journalPathFor(NOW), "");
  return repo;
}

function appOver(repo: FakeRepository) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    state: { store, now: () => NOW, pullRequests: new FakePullRequests() },
  });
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

async function openStep(
  app: ReturnType<typeof createApp>,
  nodeId: string,
  step: "execute" | "verify" | "specify",
): Promise<string> {
  const opened = await call(app, "task_open", {
    nodeId,
    step,
    summary: "Work on it.",
  });
  expect(opened.isError).toBeUndefined();
  return opened.structuredContent!.taskId as string;
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("the acceptanceCheck schema (criterion 1)", () => {
  it("refuses a path starting with !, naming it", () => {
    expect(acceptanceCheckPathProblem("!docs/**")).toContain("!docs/**");
    expect(acceptanceCheckPathProblem("!docs/**")).toContain("no exclusions");
    expect(acceptanceCheckPathProblem("docs/oracle.sh")).toBeNull();
  });

  it("refuses the fence's own bad syntax too (a leading /, for instance)", () => {
    expect(acceptanceCheckPathProblem("/docs/oracle.sh")).not.toBeNull();
  });

  it("accepts a well-formed acceptance check", () => {
    const result = acceptanceCheckSchema.safeParse({
      paths: ["docs/oracle.sh"],
      command: "bash docs/oracle.sh",
    });
    expect(result.success).toBe(true);
  });

  it("refuses zero paths, over 100, an empty or over-long command, and an over-long note", () => {
    expect(
      acceptanceCheckSchema.safeParse({ paths: [], command: "x" }).success,
    ).toBe(false);
    expect(
      acceptanceCheckSchema.safeParse({
        paths: Array.from({ length: 101 }, (_, i) => `a${i}.ts`),
        command: "x",
      }).success,
    ).toBe(false);
    expect(
      acceptanceCheckSchema.safeParse({ paths: ["a.ts"], command: "" }).success,
    ).toBe(false);
    expect(
      acceptanceCheckSchema.safeParse({
        paths: ["a.ts"],
        command: "x".repeat(501),
      }).success,
    ).toBe(false);
    expect(
      acceptanceCheckSchema.safeParse({
        paths: ["a.ts"],
        command: "x",
        note: "n".repeat(501),
      }).success,
    ).toBe(false);
  });

  it("reads absent as null: a node with no acceptanceCheck validates", () => {
    const state = plan();
    expect(
      checkState(state).findings.filter((f) => f.severity === "violation"),
    ).toHaveLength(0);
    expect(
      state.nodes.find((n) => n.id === "P1-N004")!.acceptanceCheck,
    ).toBeUndefined();
  });
});

describe("a node's acceptanceCheck field (criteria 1, 2, 3, 6)", () => {
  it("node_add takes acceptanceCheck, provably disjoint from the fence it sets", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const added = await call(app, "node_add", {
      parentId: "P1-N001",
      title: "A new node",
      outcome: "It exists.",
      fence: "src-fence",
      acceptanceCheck: { paths: ["test/oracle.sh"], command: "bash x" },
    });
    expect(added.isError).toBeUndefined();
    const id = added.structuredContent!.nodeId as string;
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === id)!.acceptanceCheck,
    ).toEqual({ paths: ["test/oracle.sh"], command: "bash x" });
  });

  it("node_add refuses an acceptanceCheck path that is not provably disjoint from the fence it sets", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const refused = await call(app, "node_add", {
      parentId: "P1-N001",
      title: "A new node",
      outcome: "It exists.",
      fence: "src-fence",
      acceptanceCheck: { paths: ["src/oracle.sh"], command: "bash x" },
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("src/oracle.sh");
    expect(refused.content[0]!.text).toContain("src-fence");
    expect(stateAtHead(repo).nodes.map((n) => n.id)).not.toContain("P1-N007");
  });

  it("node_update sets and clears a node's acceptanceCheck", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const set = await call(app, "node_update", {
      nodeId: "P1-N003",
      reason: "give it an oracle",
      acceptanceCheck: { paths: ["test/oracle.sh"], command: "bash x" },
    });
    expect(set.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N003")!.acceptanceCheck,
    ).toEqual({ paths: ["test/oracle.sh"], command: "bash x" });
    const cleared = await call(app, "node_update", {
      nodeId: "P1-N003",
      reason: "clear it",
      acceptanceCheck: null,
    });
    expect(cleared.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N003")!
        .acceptanceCheck ?? null,
    ).toBeNull();
  });

  it("node_update refuses an acceptanceCheck not provably disjoint from the node's existing fence, nothing committed", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const refused = await call(app, "node_update", {
      nodeId: "P1-N003",
      reason: "try a path inside the fence",
      acceptanceCheck: { paths: ["src/oracle.sh"], command: "bash x" },
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("src/oracle.sh");
    expect(refused.content[0]!.text).toContain("src-fence");
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N003")!
        .acceptanceCheck ?? null,
    ).toBeNull();
  });

  it("node_update refuses setting a fence that is no longer disjoint from the node's existing acceptanceCheck", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const set = await call(app, "node_update", {
      nodeId: "P1-N004",
      reason: "give an unfenced node an oracle",
      acceptanceCheck: { paths: ["src/oracle.sh"], command: "bash x" },
    });
    expect(set.isError).toBeUndefined();
    const refused = await call(app, "node_update", {
      nodeId: "P1-N004",
      reason: "now fence it over the oracle's own path",
      fence: "src-fence",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("src/oracle.sh");
    expect(refused.content[0]!.text).toContain("src-fence");
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N004")!.fence ?? null,
    ).toBeNull();
  });

  it("node_update refuses acceptanceCheck while an open execute task stands on the node, naming it", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openStep(app, "P1-N003", "execute");
    const refused = await call(app, "node_update", {
      nodeId: "P1-N003",
      reason: "try to edit the oracle mid-execute",
      acceptanceCheck: { paths: ["test/oracle.sh"], command: "bash x" },
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain(taskId);
    expect(refused.content[0]!.text).toContain(
      "not the worker's or the reviewer's to edit",
    );
  });

  it("node_update refuses acceptanceCheck while an open verify task stands on the node, naming it", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const executeId = await openStep(app, "P1-N003", "execute");
    await call(app, "task_close", {
      taskId: executeId,
      status: "closed",
      summary: "Built it.",
      branch: "a-branch",
    });
    const checkNode = stateAtHead(repo).nodes.find(
      (n) => n.parent === "P1-N003" && n.kind === "check",
    )!;
    const verifyId = await openStep(app, checkNode.id, "verify");
    const refused = await call(app, "node_update", {
      nodeId: "P1-N003",
      reason: "try to edit the oracle mid-verify",
      acceptanceCheck: { paths: ["test/oracle.sh"], command: "bash x" },
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain(verifyId);
    expect(refused.content[0]!.text).toContain(
      "not the worker's or the reviewer's to edit",
    );
  });
});

describe("task_close: a specify step delivers the node's acceptanceCheck (criterion 2, 6)", () => {
  it("applies the acceptanceCheck at a closed close, alongside fence, docs and next", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openStep(app, "P1-N002", "specify");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Specified it, with a fence and an oracle.",
      next: "execute",
      fence: "src-fence",
      acceptanceCheck: { paths: ["test/oracle.sh"], command: "bash x" },
      branch: "a-branch",
    });
    expect(closed.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N002")!.acceptanceCheck,
    ).toEqual({ paths: ["test/oracle.sh"], command: "bash x" });
  });

  it("refuses the same close when the acceptanceCheck is not disjoint from the fence it also delivers, nothing committed", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openStep(app, "P1-N002", "specify");
    const refused = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Specified it, with a conflicting oracle.",
      next: "execute",
      fence: "src-fence",
      acceptanceCheck: { paths: ["src/oracle.sh"], command: "bash x" },
      branch: "a-branch",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("src/oracle.sh");
    const t = stateAtHead(repo).tasks.find((x) => x.id === taskId)!;
    expect(t.status).toBe("open");
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N002")!
        .acceptanceCheck ?? null,
    ).toBeNull();
  });

  it("leaves the node without an acceptanceCheck when none is given", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const taskId = await openStep(app, "P1-N002", "specify");
    const closed = await call(app, "task_close", {
      taskId,
      status: "closed",
      summary: "Specified it, no oracle yet.",
      next: "execute",
      branch: "a-branch",
    });
    expect(closed.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N002")!
        .acceptanceCheck ?? null,
    ).toBeNull();
  });
});

describe("the disjointness rule itself (criterion 5)", () => {
  it("case 1: an exclusion covering the path makes it provably disjoint", () => {
    const resolved = {
      include: ["docs/**"],
      exclude: ["docs/generated/**"],
      roles: null,
    };
    expect(
      disjointnessFailure("docs/generated/oracle.sh", resolved),
    ).toBeNull();
  });

  it("case 1 does not cover a path outside the excluded directory", () => {
    const resolved = {
      include: ["docs/**"],
      exclude: ["docs/generated/**"],
      roles: null,
    };
    expect(
      disjointnessFailure("docs/plans/oracle.sh", resolved),
    ).not.toBeNull();
  });

  it("case 2: a literal segment that differs from every include proves divergence", () => {
    const resolved = { include: ["docs/*.md"], exclude: [], roles: null };
    expect(disjointnessFailure("test/oracle.sh", resolved)).toBeNull();
  });

  it("neither case holds when a literal path sits under a glob include with the same literal prefix", () => {
    const resolved = { include: ["docs/*.md"], exclude: [], roles: null };
    const failure = disjointnessFailure("docs/oracle.sh", resolved);
    expect(failure).toEqual({
      path: "docs/oracle.sh",
      fenceEntry: "docs/*.md",
    });
  });

  it("a trailing / on a fence entry is expanded to /** before either case is judged", () => {
    const resolved = { include: ["docs/"], exclude: [], roles: null };
    // docs/ -> docs/**; test/oracle.sh diverges from it at segment 0.
    expect(disjointnessFailure("test/oracle.sh", resolved)).toBeNull();
    // but docs/oracle.sh does not diverge from docs/** at all (every
    // segment position where both are literal and present agrees).
    expect(disjointnessFailure("docs/oracle.sh", resolved)).not.toBeNull();
  });
});

describe("the rule's conservatism (criterion 8)", () => {
  // docs/oracle.sh and docs/*.md are in truth disjoint (one is a
  // shell script, the other matches only .md files), but the rule is
  // structural, not semantic, so it refuses the pair anyway. The two
  // remedies (the plan, The disjointness rule): a derived fence
  // narrowed off the acceptance-check paths, or an earlier node moving
  // the files so the paths no longer sit under the fence at all.
  it("refuses docs/oracle.sh against a fence of docs/*.md, though the two never share a file", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const refused = await call(app, "node_update", {
      nodeId: "P1-N005",
      reason: "give it an oracle script beside the markdown fence",
      acceptanceCheck: { paths: ["docs/oracle.sh"], command: "bash x" },
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("docs/oracle.sh");
    expect(refused.content[0]!.text).toContain("docs-md-fence");
  });
});

describe("no fence, or no acceptanceCheck, is unaffected by the rule (criterion 9)", () => {
  it("a node with no fence takes any acceptanceCheck, however it reads against a fence's syntax", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const set = await call(app, "node_update", {
      nodeId: "P1-N004",
      reason: "give an unfenced node an oracle anywhere at all",
      acceptanceCheck: { paths: ["anything/at/all.sh"], command: "bash x" },
    });
    expect(set.isError).toBeUndefined();
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N004")!.acceptanceCheck,
    ).toEqual({ paths: ["anything/at/all.sh"], command: "bash x" });
  });

  it("a node with a fence and no acceptanceCheck is unaffected: setting the fence alone still works", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const set = await call(app, "node_update", {
      nodeId: "P1-N004",
      reason: "give it a fence, no oracle",
      fence: "docs-md-fence",
    });
    expect(set.isError).toBeUndefined();
    expect(
      checkState(stateAtHead(repo)).findings.filter(
        (f) => f.severity === "violation",
      ),
    ).toHaveLength(0);
  });
});

describe("invariant 16: a fenced node's acceptanceCheck is provably disjoint (criterion 10)", () => {
  it("finds a violation when a node carries both, not provably disjoint", () => {
    const state: State = {
      ...plan(),
      nodes: plan().nodes.map((n) =>
        n.id === "P1-N003"
          ? {
              ...n,
              acceptanceCheck: { paths: ["src/oracle.sh"], command: "bash x" },
            }
          : n,
      ),
    };
    const findings = checkState(state).findings.filter(
      (f) => f.severity === "violation",
    );
    expect(
      findings.some((f) => f.invariant === 16 && f.subject === "P1-N003"),
    ).toBe(true);
  });

  it("passes when a node carries both, provably disjoint", () => {
    const state: State = {
      ...plan(),
      nodes: plan().nodes.map((n) =>
        n.id === "P1-N003"
          ? {
              ...n,
              acceptanceCheck: { paths: ["test/oracle.sh"], command: "bash x" },
            }
          : n,
      ),
    };
    const findings = checkState(state).findings.filter(
      (f) => f.severity === "violation",
    );
    expect(findings.some((f) => f.invariant === 16)).toBe(false);
  });

  it("wedges no existing file: a fresh plan with no acceptanceCheck anywhere carries no invariant-16 finding", () => {
    const findings = checkState(plan()).findings.filter(
      (f) => f.severity === "violation",
    );
    expect(findings.some((f) => f.invariant === 16)).toBe(false);
  });
});

describe("the claim's acceptanceCheck (criterion 12)", () => {
  it("task_next answers the node's own acceptanceCheck within its record", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "node_update", {
      nodeId: "P1-N003",
      reason: "give it an oracle",
      acceptanceCheck: { paths: ["test/oracle.sh"], command: "bash x" },
    });
    const next = await call(app, "task_next", { role: "implementer" });
    const nextNode = (
      next.structuredContent!.next as { node: Record<string, unknown> }
    ).node;
    expect(nextNode.id).toBe("P1-N003");
    expect(nextNode.acceptanceCheck).toEqual({
      paths: ["test/oracle.sh"],
      command: "bash x",
    });
  });

  it("task_open answers the node's own acceptanceCheck within its record", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "node_update", {
      nodeId: "P1-N003",
      reason: "give it an oracle",
      acceptanceCheck: { paths: ["test/oracle.sh"], command: "bash x" },
    });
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
    expect(answeredNode.acceptanceCheck).toEqual({
      paths: ["test/oracle.sh"],
      command: "bash x",
    });
  });

  it("plan_read with a node answers its acceptanceCheck too", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "node_update", {
      nodeId: "P1-N003",
      reason: "give it an oracle",
      acceptanceCheck: { paths: ["test/oracle.sh"], command: "bash x" },
    });
    const read = await call(app, "plan_read", { node: "P1-N003" });
    expect(
      (read.structuredContent!.node as Record<string, unknown>).acceptanceCheck,
    ).toEqual({ paths: ["test/oracle.sh"], command: "bash x" });
  });
});
