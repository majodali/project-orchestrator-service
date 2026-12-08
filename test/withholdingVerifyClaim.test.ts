import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import { WITHHELD } from "../src/review/settings.js";
import { decision, node, stateJson, task } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequestDetails,
  FakePullRequests,
  FakeRepository,
  NOW,
  SHA_A,
  viewEnv,
} from "./support/view.js";

/**
 * The withholding verify claim (P6-N050; P6-N009, child A1,
 * docs/specs/p6-n009-review-rules-in-the-service.md, Criteria of
 * child A1): on, `review.withholdWorkerAccount` replaces the worker's
 * own account with the diff and the node's documents; off, as shipped,
 * nothing changes from P2-N087.
 */

const ORIGINAL_ENV = { ...process.env };
const PR = "majodali/project-orchestrator#51";
const PLAN_DOC = "docs/plans/p1-n002.md";
const SPEC_DOC = "docs/specs/p1-n002.md";

/** A verified node with one closed execute task on `PR`, its check
 * node carrying a copy of its documents, the way `enterVerifying`
 * builds one. */
function plan(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({ id: "P1-N001", title: "The line of work", stage: "broken-down" }),
      node({
        id: "P1-N002",
        title: "The part to build",
        stage: "verifying",
        parent: "P1-N001",
        docs: { plan: PLAN_DOC, spec: SPEC_DOC },
      }),
      node({
        id: "P1-N003",
        title: "Verification of The part to build",
        kind: "check",
        stage: "specified",
        parent: "P1-N002",
        outcome: "P1-N002 is verified against its outcome.",
        docs: { plan: PLAN_DOC, spec: SPEC_DOC },
      }),
    ],
    tasks: [
      task({
        id: "T001",
        node: "P1-N002",
        step: "plan",
        summary: "Planned the part.",
        pr: null,
      }),
      task({
        id: "T002",
        node: "P1-N002",
        step: "specify",
        summary: "Specified the part.",
        pr: null,
      }),
      task({
        id: "T003",
        node: "P1-N002",
        step: "execute",
        summary: "Built the part.",
        pr: PR,
      }),
    ],
    decisions: [],
    lines: { P1: { name: "The founding line", purpose: "Everything here." } },
  };
}

function repoWith(state: State): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  repo.setFile(SHA_A, PLAN_DOC, "The plan's own criteria list.");
  repo.setFile(SHA_A, SPEC_DOC, "The specification's own criteria list.");
  repo.setFile(SHA_A, journalPathFor(NOW), "");
  return repo;
}

function withReview(
  repo: FakeRepository,
  review: Record<string, unknown>,
): void {
  repo.setFile(
    SHA_A,
    "orchestration/orchestrator.json",
    JSON.stringify({ review }),
  );
}

function appOver(
  repo: FakeRepository,
  pullRequests = new FakePullRequests(),
  pullRequestDetails = new FakePullRequestDetails(),
) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    state: { store, now: () => NOW, pullRequests, pullRequestDetails },
    view: { reader: repo, store, pullRequests, now: () => NOW },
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
      params: {
        name,
        arguments:
          name === "task_open" ? { ...args, taken: "assistant" } : args,
      },
    }),
  });
  const body = (await res.json()) as { result: Record<string, unknown> };
  return body.result as {
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
    content: Array<{ text: string }>;
  };
}

function openVerify(app: ReturnType<typeof createApp>) {
  return call(app, "task_open", { nodeId: "P1-N003", step: "verify" });
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("off, as shipped (criterion 1 and 2)", () => {
  it("answers exactly what P2-N087 answers today: no files, patch or criteria block", async () => {
    const repo = repoWith(plan());
    const details = new FakePullRequestDetails();
    details.set(PR, { description: "What it does." });
    const app = appOver(repo, new FakePullRequests(), details);
    const opened = await openVerify(app);
    expect(opened.isError).toBeFalsy();
    const pullRequests = opened.structuredContent!.pullRequests as Record<
      string,
      unknown
    >;
    expect(pullRequests).toEqual({
      readable: [
        expect.objectContaining({ ref: PR, description: "What it does." }),
      ],
      unreadable: [],
    });
    const readable = (pullRequests.readable as Record<string, unknown>[])[0]!;
    expect(readable.files).toBeUndefined();
    expect(readable.patch).toBeUndefined();
    expect(opened.structuredContent!.criteria).toBeUndefined();
  });

  it("reads the same absent setting whether the file is missing or carries no review section", async () => {
    const repo = repoWith(plan());
    repo.setFile(SHA_A, "orchestration/orchestrator.json", JSON.stringify({}));
    const app = appOver(repo);
    const opened = await openVerify(app);
    expect(
      (opened.structuredContent!.pullRequests as Record<string, unknown>)
        .readable,
    ).toEqual([expect.objectContaining({ description: "What it does." })]);
  });
});

describe("on (criteria 3, 4 and 6)", () => {
  it("carries every changed file, whatever the diff's size, and withholds the description", async () => {
    const repo = repoWith(plan());
    withReview(repo, { withholdWorkerAccount: true });
    const prs = new FakePullRequests();
    prs.setChangedFiles(PR, [
      {
        filename: "src/a.ts",
        status: "modified",
        additions: 3,
        deletions: 1,
        patch: "@@ -1 +1 @@\n-x\n+y",
      },
      {
        filename: "src/new.ts",
        previousFilename: "src/old.ts",
        status: "renamed",
        additions: 0,
        deletions: 0,
      },
    ]);
    const details = new FakePullRequestDetails();
    details.set(PR, { description: "What it does." });
    const app = appOver(repo, prs, details);
    const opened = await openVerify(app);
    expect(opened.isError).toBeFalsy();
    const pr = (
      (opened.structuredContent!.pullRequests as Record<string, unknown>)
        .readable as Record<string, unknown>[]
    )[0]!;
    expect(pr.description).toBe(WITHHELD);
    expect(pr.files).toEqual([
      { path: "src/a.ts", status: "modified", additions: 3, deletions: 1 },
      {
        path: "src/new.ts",
        previousPath: "src/old.ts",
        status: "renamed",
        additions: 0,
        deletions: 0,
      },
    ]);
    expect(pr.patch).toContain("src/a.ts");
    expect(pr.patch).toContain("-x");
    expect(pr.patch).toContain("+y");
  });

  it("cuts the patch at diffBytes, naming the characters and files dropped", async () => {
    const repo = repoWith(plan());
    withReview(repo, { withholdWorkerAccount: true, diffBytes: 80 });
    const prs = new FakePullRequests();
    prs.setChangedFiles(PR, [
      {
        filename: "a.ts",
        status: "modified",
        additions: 1,
        deletions: 0,
        patch: "a".repeat(100),
      },
      {
        filename: "b.ts",
        status: "modified",
        additions: 1,
        deletions: 0,
        patch: "b".repeat(100),
      },
    ]);
    const app = appOver(repo, prs);
    const opened = await openVerify(app);
    const pr = (
      (opened.structuredContent!.pullRequests as Record<string, unknown>)
        .readable as Record<string, unknown>[]
    )[0]!;
    const patch = pr.patch as string;
    expect(Buffer.byteLength(patch, "utf8")).toBeGreaterThan(80);
    expect(patch).toMatch(/more characters and \d+ more files cut/);
    expect(patch).not.toContain("b.ts");
    // `files` is never cut by diffBytes (criterion 3: "whatever the size").
    expect(pr.files).toHaveLength(2);
  });

  it("withholds every execute task's summary, keeps plan and specify, marked rather than dropped", async () => {
    const repo = repoWith(plan());
    withReview(repo, { withholdWorkerAccount: true });
    const app = appOver(repo);
    const opened = await openVerify(app);
    const tasks = opened.structuredContent!.tasks as Array<{
      id: string;
      step: string;
      summary: string | null;
    }>;
    const byId = new Map(tasks.map((t) => [t.id, t]));
    expect(byId.get("T001")!.summary).toBe("Planned the part.");
    expect(byId.get("T002")!.summary).toBe("Specified the part.");
    expect(byId.get("T003")!.summary).toBe(WITHHELD);
  });
});

describe("the criteria block (criterion 5)", () => {
  it("carries the node's plan and spec, cut at documentBytes", async () => {
    const repo = repoWith(plan());
    withReview(repo, { withholdWorkerAccount: true, documentBytes: 10 });
    const app = appOver(repo);
    const opened = await openVerify(app);
    const criteria = opened.structuredContent!.criteria as {
      plan: { text: string };
      spec: { text: string };
    };
    expect(criteria.plan.text.startsWith("The plan's")).toBe(true);
    expect(criteria.plan.text).toMatch(/more characters cut/);
    expect(criteria.spec.text).toMatch(/more characters cut/);
  });

  it("names the plan as null for a node carrying only docs.spec", async () => {
    const state = plan();
    const checkNode = state.nodes.find((n) => n.id === "P1-N003")!;
    const verified = state.nodes.find((n) => n.id === "P1-N002")!;
    verified.docs = { plan: null, spec: SPEC_DOC };
    checkNode.docs = { plan: null, spec: SPEC_DOC };
    const repo = repoWith(state);
    withReview(repo, { withholdWorkerAccount: true });
    const app = appOver(repo);
    const opened = await openVerify(app);
    const criteria = opened.structuredContent!.criteria as {
      plan: unknown;
      spec: { text: string };
    };
    expect(criteria.plan).toBeNull();
    expect(criteria.spec.text).toContain("specification's own criteria list");
  });
});

describe("a failed read never fails the claim (criterion 8)", () => {
  it("names an unreadable diff, and still commits the claim", async () => {
    const repo = repoWith(plan());
    withReview(repo, { withholdWorkerAccount: true });
    const prs = new FakePullRequests();
    prs.failRead(PR);
    const app = appOver(repo, prs);
    const opened = await openVerify(app);
    expect(opened.isError).toBeFalsy();
    const pr = (
      (opened.structuredContent!.pullRequests as Record<string, unknown>)
        .readable as Record<string, unknown>[]
    )[0]!;
    expect(pr.files).toBeUndefined();
    expect(pr.filesUnreadable).toContain("could not read");
  });

  it("names an unreadable document, and still commits the claim", async () => {
    const repo = repoWith(plan());
    withReview(repo, { withholdWorkerAccount: true });
    repo.failRead = { path: PLAN_DOC, status: 500 };
    const app = appOver(repo);
    const opened = await openVerify(app);
    expect(opened.isError).toBeFalsy();
    const criteria = opened.structuredContent!.criteria as {
      plan: { error: string };
      spec: { text: string };
    };
    expect(criteria.plan.error).toContain("could not fetch");
    expect(criteria.spec.text).toContain("specification's own criteria list");
  });
});

describe("patch and criteria are bounded by their own caps, not the envelope budget (criterion 9)", () => {
  it("keeps both whole even once the envelope itself is reduced", async () => {
    const repo = repoWith(plan());
    withReview(repo, { withholdWorkerAccount: true, diffBytes: 100_000 });
    const bigPatch = "x".repeat(30_000);
    const prs = new FakePullRequests();
    prs.setChangedFiles(PR, [
      {
        filename: "a.ts",
        status: "modified",
        additions: 1,
        deletions: 0,
        patch: bigPatch,
      },
    ]);
    const app = appOver(repo, prs);
    const opened = await openVerify(app);
    expect(opened.structuredContent!.shortened).toBeDefined();
    const pr = (
      (opened.structuredContent!.pullRequests as Record<string, unknown>)
        .readable as Record<string, unknown>[]
    )[0]!;
    expect((pr.patch as string).length).toBeGreaterThan(29_000);
    const criteria = opened.structuredContent!.criteria as {
      plan: { text: string };
    };
    expect(criteria.plan.text).toBe("The plan's own criteria list.");
  });
});

describe("a rework's claim keeps the previous reviewer's account (criterion 7)", () => {
  it("carries the failed round's own text, unaffected by withholding", async () => {
    const state = plan();
    state.nodes.find((n) => n.id === "P1-N003")!.hold = {
      kind: "blocked",
      reason: "Criterion 3 is not met.",
    };
    state.tasks.push(
      task({
        id: "T004",
        node: "P1-N003",
        step: "verify",
        status: "closed",
        summary: "Criterion 3 is not met.",
      }),
    );
    const repo = repoWith(state);
    withReview(repo, { withholdWorkerAccount: true });
    const app = appOver(repo);
    const opened = await call(app, "task_open", {
      nodeId: "P1-N002",
      step: "execute",
      taken: "assistant",
    });
    expect(opened.isError).toBeFalsy();
    const rework = opened.structuredContent!.rework as { failed: string };
    expect(rework.failed).toBe("Criterion 3 is not met.");
  });
});

/**
 * The claim's decisions block withholds a worker-raised decision of
 * the verified node (P6-N069, criteria 4 and 5): `question`,
 * `options`, `default`, `chosen`, `rationale` and `ownerWords` marked
 * withheld, keeping `id`, `node`, `decided`, `source` and `parked`.
 * Every other decision — the planner's own ask, and an ancestor's —
 * stays exactly as the claim answers it today.
 */
function planWithDecisions(): State {
  const state = plan();
  state.decisions = [
    decision({
      id: "D800",
      node: "P1-N001",
      question: "An ancestor's own decision, raised before the journal.",
      chosen: "kept whole regardless",
      decided: "2026-10-01",
      source: "docs/x.md",
    }),
    decision({
      id: "D900",
      node: "P1-N002",
      question: "The worker's own account of the implementation.",
      options: ["mechanism A", "mechanism B"],
      default: "mechanism A",
      chosen: "mechanism B",
      decided: "2026-10-15",
      rationale: "Asked by T003 at close.",
    }),
    decision({
      id: "D901",
      node: "P1-N002",
      question: "The planner's own ask, on the same node.",
      chosen: "the planner's own answer",
      decided: "2026-10-20",
      rationale: "Asked by T001 at close.",
    }),
  ];
  return state;
}

describe("off: decisions answer exactly as today, down to the last key (criterion 1)", () => {
  it("keeps every decision's chosen text, cut not withheld", async () => {
    const repo = repoWith(planWithDecisions());
    const app = appOver(repo);
    const opened = await openVerify(app);
    const decisions = opened.structuredContent!.decisions as Array<
      Record<string, unknown>
    >;
    const d900 = decisions.find((d) => d.id === "D900")!;
    expect(d900.chosen).toBe("mechanism B");
    expect(Object.hasOwn(d900, "options")).toBe(false);
    expect(Object.hasOwn(d900, "originUnreadable")).toBe(false);
  });
});

describe("on: the claim's decisions block (P6-N069, criteria 4 and 5)", () => {
  it("withholds the verified node's own worker-raised decision, keeping the rest whole", async () => {
    const repo = repoWith(planWithDecisions());
    withReview(repo, { withholdWorkerAccount: true });
    const app = appOver(repo);
    const opened = await openVerify(app);
    const decisions = opened.structuredContent!.decisions as Array<
      Record<string, unknown>
    >;
    const byId = new Map(decisions.map((d) => [d.id, d]));

    const d900 = byId.get("D900")!;
    expect(d900).toMatchObject({
      id: "D900",
      node: "P1-N002",
      decided: "2026-10-15",
      question: WITHHELD,
      options: WITHHELD,
      default: WITHHELD,
      chosen: WITHHELD,
      rationale: WITHHELD,
    });

    const d901 = byId.get("D901")!;
    expect(d901.chosen).toBe("the planner's own answer");

    const d800 = byId.get("D800")!;
    expect(d800.chosen).toBe("kept whole regardless");
  });
});
