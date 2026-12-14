import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createApp } from "../src/httpApp.js";
import { checkState, classifyAll } from "../src/model/check.js";
import {
  candidates,
  offerOn,
  supersededPullRequestsOf,
} from "../src/model/loop.js";
import { renderPlan } from "../src/model/render.js";
import { journalPathFor, StateStore } from "../src/model/store.js";
import { formatState, stateSchema, type State } from "../src/model/schema.js";
import { summarizeCheckRuns } from "../src/planRegister/commitChecks.js";
import {
  GithubAppPullRequests,
  NotMergeableError,
  ensureMerged,
  mergeRefusalRawText,
} from "../src/planRegister/pullRequests.js";
import { SERVER_INSTRUCTIONS } from "../src/stateTools.js";
import { decision, node, stateJson, task } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequests,
  FakeRepository,
  NOW,
  OWNER,
  REPO,
  SHA_A,
  attributeText,
  validCookie,
  viewEnv,
} from "./support/view.js";

/**
 * The fixes of 2026-11-11, after the loop's first real use: a hold or
 * a park pauses what is below it; an obsolete node is removed; a node
 * is done only when its pull requests are merged, and the service
 * merges them; every standing decision reaches a task; `node_update`
 * can move a node to verifying; a session is told the protocol; the
 * view shows the commit's check status.
 */

const ORIGINAL_ENV = { ...process.env };
const PR = "majodali/project-orchestrator#40";

function plan(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({ id: "P1-N001", title: "The line of work", stage: "broken-down" }),
      node({
        id: "P1-N002",
        title: "The part to build",
        stage: "specified",
        parent: "P1-N001",
      }),
      node({
        id: "P1-N003",
        title: "The part to plan",
        stage: "identified",
        parent: "P1-N001",
        after: ["P1-N002"],
        outcome: null,
      }),
      node({ id: "P2-N001", title: "Another line", stage: "broken-down" }),
      node({
        id: "P2-N002",
        title: "Its only part",
        stage: "specified",
        parent: "P2-N001",
      }),
    ],
    tasks: [],
    decisions: [],
    lines: {
      P1: { name: "The founding line", purpose: "Everything here." },
      P2: { name: "Another thread", purpose: "Everything else." },
    },
  };
}

function repoWith(state: State): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  return repo;
}

function appOver(repo: FakeRepository, pullRequests = new FakePullRequests()) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    state: { store, now: () => NOW, pullRequests },
    view: { reader: repo, store, pullRequests, now: () => NOW },
  });
}

async function rpc(
  app: ReturnType<typeof createApp>,
  method: string,
  params: Record<string, unknown>,
) {
  const res = await app.request("/mcp/majodali/project-orchestrator", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${FAKE_MCP_TOKEN}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return (await res.json()) as { result: Record<string, unknown> };
}

/** The tools a session may call only under a task or on the owner's
 * instruction. A test that gives neither writes as the owner
 * dictated, so that it tests the write and not the authority. */
const GUARDED = new Set([
  "node_update",
  "node_add",
  "node_remove",
  "decision_open",
  "decision_close",
]);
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

/** A test's bare `task_open` stands for a session claiming directly,
 * with no fired event behind it: it must name the way (P5-N010,
 * criterion 2), and the tests here are not testing which. */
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
  const body = await rpc(app, "tools/call", {
    name,
    arguments: withAuthority(name, withTaken(name, args)),
  });
  return body.result as {
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
    content: Array<{ text: string }>;
  };
}

function stateAtHead(repo: FakeRepository): State {
  return JSON.parse(
    repo.files.get(repo.heads.get("main")!)!.get("orchestration/state.json")!,
  ) as State;
}

/** What `plan-state check` means by canonical: the committed bytes
 * equal `formatState` of the same text read back through the schema
 * (src/model/cli.ts, the `check` command, invariant 1; P4-N054). */
function isCanonical(repo: FakeRepository): boolean {
  const raw = repo.files
    .get(repo.heads.get("main")!)!
    .get("orchestration/state.json")!;
  const { state } = checkState(JSON.parse(raw));
  return state !== null && formatState(state) === raw;
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("a hold or a park above", () => {
  it("pauses everything below a held node and below a parked one", () => {
    const state = plan();
    state.nodes[0]!.hold = {
      kind: "gated",
      reason: "the owner reviews the line",
    };
    state.nodes[3]!.stage = "parked";
    const classes = classifyAll(state);
    expect(classes.get("P1-N001")).toBe("gated");
    expect(classes.get("P1-N002")).toBe("paused");
    expect(classes.get("P1-N003")).toBe("paused");
    expect(classes.get("P2-N002")).toBe("paused");
    expect(offerOn(state.nodes[1]!, state)).toEqual({
      offered: false,
      why: {
        reason: "paused",
        by: "P1-N001",
        how: "held gated: the owner reviews the line",
      },
    });
    expect(offerOn(state.nodes[4]!, state)).toMatchObject({
      why: { reason: "paused", by: "P2-N001", how: "parked" },
    });
    expect(candidates(state)).toEqual([]);
    expect(renderPlan(state)).toContain(
      "## Paused by a hold or a park above\n\n- The part to build (P1-N002) [specified] — under The line of work (P1-N001)",
    );
  });

  it("leaves a plan with nothing paused rendering as before, and refuses a claim under a hold", async () => {
    expect(renderPlan(plan())).not.toContain("Paused");
    const state = plan();
    state.nodes[0]!.hold = { kind: "blocked", reason: "no budget" };
    const claim = await call(appOver(repoWith(state)), "task_open", {
      nodeId: "P1-N002",
      step: "execute",
    });
    expect(claim.isError).toBe(true);
    expect(claim.content[0]!.text).toContain(
      "P1-N001 above it is held blocked: no budget",
    );
  });

  it("shows what pauses a node in the tree", async () => {
    const state = plan();
    state.nodes[3]!.stage = "parked";
    const res = await appOver(repoWith(state)).request(
      `/view/${OWNER}/${REPO}?open=all`,
      {
        headers: { Cookie: validCookie() },
      },
    );
    const html = await res.text();
    // Node P5-N063 (C1) keeps which ancestor pauses a node as an
    // attribute, no longer a text note on the row (criterion 4): the
    // row carries no text besides its title, its identifier and, were
    // it present, a decision count.
    expect(html).toContain('data-paused-by="P2-N001"');
    expect(html).not.toContain("paused by Another line");
  });
});

describe("node_remove", () => {
  it("removes a node with its subtree, tasks and decisions, drops dependencies on it, and climbs", async () => {
    const state = plan();
    state.nodes[1]!.stage = "done";
    state.nodes[1]!.done = "2026-10-01";
    state.nodes[2]!.after = [];
    state.nodes[4]!.after = ["P1-N003"];
    state.tasks.push(task({ id: "T001", node: "P1-N003" }));
    state.decisions.push(
      decision({
        id: "D001",
        node: "P1-N003",
        question: "Keep it?",
        default: "no",
        chosen: "no",
        decided: "2026-10-01",
      }),
    );
    const repo = repoWith(state);
    const removed = await call(appOver(repo), "node_remove", {
      nodeId: "P1-N003",
      reason: "superseded by the rebuilt loop",
      session: "session one",
    });
    expect(removed.isError).toBeUndefined();
    expect(removed.structuredContent).toMatchObject({
      removed: ["P1-N003"],
      tasks: ["T001"],
      decisions: ["D001"],
      unlinked: ["P2-N002 no longer waits for P1-N003"],
      // Its last open sibling gone, the parent's work is all done.
      moved: ["P1-N001 verifying, check node P1-N004"],
    });
    const s = stateAtHead(repo);
    expect(s.nodes.some((n) => n.id === "P1-N003")).toBe(false);
    expect(s.tasks).toEqual([]);
    expect(s.decisions).toEqual([]);
    expect(s.nodes.find((n) => n.id === "P2-N002")!.after).toEqual([]);
    // No identifier is reused: the check node took P1-N004, not the
    // removed P1-N003, and the next task and decision skip theirs.
    expect(s.highWater).toEqual({ P1: 3, T: 1, D: 1 });
    expect(checkState(s).findings).toEqual([]);
    expect(repo.commits[0]!.message).toBe(
      "P1-N003 removed: superseded by the rebuilt loop (no task: the owner's instruction)",
    );
    expect(
      repo.files.get(repo.heads.get("main")!)!.get(journalPathFor(NOW)),
    ).toContain('node_remove P1-N003 \\"The part to plan\\"');
    const opened = await call(appOver(repo), "decision_open", {
      nodeId: null,
      question: "A new question?",
      default: "yes",
    });
    expect(opened.structuredContent!.decisionId).toBe("D002");
  });

  it("removes a whole subtree, and refuses while a task is open under it", async () => {
    const state = plan();
    state.tasks.push(
      task({ id: "T001", node: "P2-N002", status: "open", closed: null }),
    );
    const repo = repoWith(state);
    const app = appOver(repo);
    const refused = await call(app, "node_remove", {
      nodeId: "P2-N001",
      reason: "the line is obsolete",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain(
      "task T001 is open under P2-N001",
    );
    expect(repo.commits).toHaveLength(0);
    const ok = await call(app, "node_remove", {
      nodeId: "P1-N001",
      reason: "the line is obsolete",
    });
    expect(ok.structuredContent!.removed).toEqual([
      "P1-N001",
      "P1-N002",
      "P1-N003",
    ]);
    expect(stateAtHead(repo).nodes.map((n) => n.id)).toEqual([
      "P2-N001",
      "P2-N002",
    ]);
  });

  it("refuses a node with a done descendant until it is named, then removes it and names every node in the journal (P2-N091)", async () => {
    const state = plan();
    state.nodes[1]!.stage = "done";
    state.nodes[1]!.done = "2026-10-01";
    const repo = repoWith(state);
    const app = appOver(repo);
    const refused = await call(app, "node_remove", {
      nodeId: "P1-N001",
      reason: "the line is obsolete",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain(
      'P1-N001 has done node(s) beneath it: P1-N002 "The part to build"',
    );
    expect(repo.commits).toHaveLength(0);

    const ok = await call(app, "node_remove", {
      nodeId: "P1-N001",
      reason: "the line is obsolete",
      confirmDone: ["P1-N002"],
    });
    expect(ok.isError).toBeUndefined();
    expect(ok.structuredContent!.removed).toEqual([
      "P1-N001",
      "P1-N002",
      "P1-N003",
    ]);
    expect(stateAtHead(repo).nodes.map((n) => n.id)).toEqual([
      "P2-N001",
      "P2-N002",
    ]);
    expect(
      repo.files.get(repo.heads.get("main")!)!.get(journalPathFor(NOW)),
    ).toContain(
      'removed P1-N001 \\"The line of work\\", P1-N002 \\"The part to build\\", P1-N003 \\"The part to plan\\"',
    );
  });

  it("removes a node with no done descendant as today, without naming confirmDone", async () => {
    const repo = repoWith(plan());
    const ok = await call(appOver(repo), "node_remove", {
      nodeId: "P1-N001",
      reason: "the line is obsolete",
    });
    expect(ok.isError).toBeUndefined();
    expect(ok.structuredContent!.removed).toEqual([
      "P1-N001",
      "P1-N002",
      "P1-N003",
    ]);
  });
});

describe("node_update and verifying", () => {
  it("raises the check node when a node is moved to verifying, and removes it when the node is moved back", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const up = await call(app, "node_update", {
      nodeId: "P1-N002",
      reason: "built outside the loop",
      stage: "verifying",
    });
    expect(up.isError).toBeUndefined();
    expect(up.structuredContent!.changes).toEqual([
      "stage specified -> verifying",
      "check node P1-N004",
    ]);
    let s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N004")).toMatchObject({
      kind: "check",
      parent: "P1-N002",
      stage: "specified",
    });
    expect(checkState(s).findings).toEqual([]);
    const back = await call(app, "node_update", {
      nodeId: "P1-N002",
      reason: "not built after all",
      stage: "executing",
    });
    expect(back.structuredContent!.changes).toEqual([
      "stage verifying -> executing",
      "P1-N004 removed",
    ]);
    s = stateAtHead(repo);
    expect(s.nodes.some((n) => n.kind === "check")).toBe(false);
    expect(checkState(s).findings).toEqual([]);
  });
});

describe("done needs the pull request merged", () => {
  async function built(app: ReturnType<typeof createApp>) {
    await call(app, "task_open", { nodeId: "P1-N002", step: "execute" });
    return call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built.",
      pr: PR,
    });
  }

  it("leaves an execute step's pull request open at its close, and merges it when the verification closes", async () => {
    const prs = new FakePullRequests();
    const repo = repoWith(plan());
    const app = appOver(repo, prs);
    const closed = await built(app);
    expect(closed.structuredContent).toMatchObject({ pr: PR, merged: [] });
    expect(prs.merges).toEqual([]);
    await call(app, "task_open", { nodeId: "P1-N004", step: "verify" });
    const verified = await call(app, "task_close", {
      taskId: "T002",
      status: "closed",
      summary: "Meets its outcome.",
      report: "Checked every criterion by hand: it meets its outcome.",
    });
    expect(verified.isError).toBeUndefined();
    expect(verified.structuredContent!.merged).toEqual([PR]);
    expect(prs.merges).toEqual([PR]);
    expect(stateAtHead(repo).nodes.find((n) => n.id === "P1-N002")!.stage).toBe(
      "done",
    );
  });

  it("refuses the verification's close, with nothing committed, while the pull request cannot be merged", async () => {
    const prs = new FakePullRequests();
    const repo = repoWith(plan());
    const app = appOver(repo, prs);
    await built(app);
    await call(app, "task_open", { nodeId: "P1-N004", step: "verify" });
    const before = repo.commits.length;
    prs.set(PR, { mergeableState: "unstable" });
    const refused = await call(app, "task_close", {
      taskId: "T002",
      status: "closed",
      summary: "Meets its outcome.",
      report: "Checked every criterion by hand: it meets its outcome.",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain(
      `${PR} cannot be merged: its checks are failing or still running`,
    );
    expect(refused.content[0]!.text).toContain("Nothing was committed");
    expect(refused.content[0]!.text).toContain(
      "GitHub's own answer: mergeable true, mergeable_state unstable.",
    );
    // Nothing in the state changed, but the refusal itself is on
    // record: one journal commit, naming GitHub's raw answer
    // (P2-N163, criterion 1), plus one more for the service's own
    // symptom (P5-N113, criterion 6).
    expect(repo.commits).toHaveLength(before + 2);
    expect(stateAtHead(repo).tasks.find((t) => t.id === "T002")!.status).toBe(
      "open",
    );
    expect(stateAtHead(repo).improvements).toMatchObject([
      { source: "service", place: { node: "P1-N004" } },
    ]);
    const refusalLines = repo.files
      .get(repo.heads.get("main")!)!
      .get(journalPathFor(NOW))!
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((l) => l.event === "merge-refused");
    expect(refusalLines).toHaveLength(1);
    expect(refusalLines[0]).toMatchObject({
      node: "P1-N002",
      task: "T002",
      ref: PR,
      mergeable: true,
      mergeableState: "unstable",
      mergeCall: null,
      reason: "its checks are failing or still running",
    });
    // A failed verification merges nothing.
    const failed = await call(app, "task_close", {
      taskId: "T002",
      status: "blocked",
      summary: "No tests.",
      report: "The outcome is not met: no tests cover the new code.",
    });
    expect(failed.isError).toBeUndefined();
    expect(prs.merges).toEqual([]);
  });

  it("merges a planning step's pull request at its close, and opens one for a branch", async () => {
    const prs = new FakePullRequests();
    const state = plan();
    state.nodes[2]!.after = [];
    const repo = repoWith(state);
    const app = appOver(repo, prs);
    await call(app, "task_open", { nodeId: "P1-N003", step: "plan" });
    const planned = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Planned.",
      outcome: "The part is planned.",
      branch: "plan-the-part",
    });
    expect(planned.isError).toBeUndefined();
    expect(prs.created).toEqual([
      {
        repo: "majodali/project-orchestrator",
        branch: "plan-the-part",
        title: "P1-N003 plan: The part to plan",
      },
    ]);
    expect(planned.structuredContent).toMatchObject({
      pr: "majodali/project-orchestrator#901",
      merged: ["majodali/project-orchestrator#901"],
    });
    expect(stateAtHead(repo).tasks[0]!.pr).toBe(
      "majodali/project-orchestrator#901",
    );
  });

  it("merges on the owner's acceptance in the view, and on node_update to done", async () => {
    const prs = new FakePullRequests();
    const repo = repoWith(plan());
    const app = appOver(repo, prs);
    await built(app);
    prs.set(PR, { mergeableState: "dirty" });
    const post = () =>
      app.request(`/view/${OWNER}/${REPO}/node/P1-N002/action`, {
        method: "POST",
        headers: {
          Cookie: validCookie(),
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: "action=accept-review",
      });
    const refused = await post();
    expect(refused.status).toBe(409);
    expect(attributeText(await refused.text(), "data-error")).toContain(
      `${PR} cannot be merged: it conflicts with its base branch`,
    );
    expect(stateAtHead(repo).nodes.find((n) => n.id === "P1-N002")!.stage).toBe(
      "verifying",
    );
    prs.set(PR, { mergeableState: "clean" });
    const accepted = await post();
    expect(accepted.status).toBe(200);
    expect(prs.merges).toEqual([PR]);
    expect(stateAtHead(repo).nodes.find((n) => n.id === "P1-N002")!.stage).toBe(
      "done",
    );

    // The same rule on node_update: an already merged one is not merged twice.
    const repo2 = repoWith(plan());
    const prs2 = new FakePullRequests();
    const app2 = appOver(repo2, prs2);
    await built(app2);
    prs2.set(PR, { open: false, merged: true });
    const done = await call(app2, "node_update", {
      nodeId: "P1-N002",
      reason: "accepted",
      stage: "done",
    });
    expect(done.isError).toBeUndefined();
    expect(prs2.merges).toEqual([]);
  });

  it("waits briefly for GitHub to compute mergeability, and names each reason a pull request cannot merge", async () => {
    const prs = new FakePullRequests();
    let asked = 0;
    const get = prs.get.bind(prs);
    prs.get = async (ref) => {
      asked += 1;
      return {
        ...(await get(ref)),
        mergeableState: asked < 3 ? "unknown" : "clean",
      };
    };
    const waits: number[] = [];
    const result = await ensureMerged(
      () => prs,
      [PR, PR],
      async (ms) => {
        waits.push(ms);
      },
    );
    expect(result).toEqual({
      merged: [PR],
      already: [],
      mergeCommits: [{ ref: PR, sha: "m".repeat(40) }],
      leftOut: [],
    });
    expect(waits).toEqual([1000, 1000]);
    const closed = new FakePullRequests();
    closed.set(PR, { open: false });
    await expect(ensureMerged(() => closed, [PR])).rejects.toThrow(
      "it was closed without merging",
    );
    const draft = new FakePullRequests();
    draft.set(PR, { draft: true });
    await expect(ensureMerged(() => draft, [PR])).rejects.toBeInstanceOf(
      NotMergeableError,
    );
    // Nothing to merge builds no client at all.
    await expect(
      ensureMerged(() => {
        throw new Error("not configured");
      }, []),
    ).resolves.toEqual({
      merged: [],
      already: [],
      mergeCommits: [],
      leftOut: [],
    });
  });
});

describe("GitHub's own answer in a refused merge (P2-N163)", () => {
  // P2-N165, criterion 2: `blocked` no longer refuses on sight. This
  // replaces the P2-N163 test of the same name, which asserted the
  // opposite — the new behaviour this forces, named here as the
  // criterion requires.
  it("asks GitHub's merge call rather than refusing a blocked reading on sight, and merges when that call succeeds", async () => {
    const prs = new FakePullRequests();
    prs.set(PR, { mergeable: false, mergeableState: "blocked" });
    const result = await ensureMerged(() => prs, [PR]);
    expect(result.merged).toEqual([PR]);
    expect(prs.merges).toEqual([PR]);
  });

  it("carries GitHub's rules evaluation, a rule named, when a blocked reading's merge call is itself refused (P2-N165, criterion 1)", async () => {
    const prs = new FakePullRequests();
    prs.set(PR, { mergeable: false, mergeableState: "blocked" });
    prs.failMerge(PR, 405, "Not mergeable.");
    const err = await ensureMerged(() => prs, [PR]).catch((e) => e);
    expect(err).toBeInstanceOf(NotMergeableError);
    expect((err as NotMergeableError).detail).toEqual({
      mergeable: false,
      mergeableState: "blocked",
      mergeCall: { status: 405, body: "Not mergeable." },
      rules: {
        rules: [
          {
            type: "non_fast_forward",
            rulesetId: 1,
            rulesetName: "MainProtection",
            canBypass: "never",
          },
        ],
        omitted: 0,
      },
    });
    expect(mergeRefusalRawText(err as NotMergeableError)).toContain(
      'non_fast_forward (ruleset "MainProtection", id 1): can bypass never',
    );
  });

  it("names no rule found, when GitHub's rules read answers none for the branch", async () => {
    const prs = new FakePullRequests();
    prs.set(PR, { mergeable: false, mergeableState: "blocked" });
    prs.failMerge(PR, 405, "Not mergeable.");
    prs.setRules(PR, { rules: [], omitted: 0 });
    const err = await ensureMerged(() => prs, [PR]).catch((e) => e);
    expect((err as NotMergeableError).detail.rules).toEqual({
      rules: [],
      omitted: 0,
    });
    expect(mergeRefusalRawText(err as NotMergeableError)).toContain(
      "no rule applies to the base branch.",
    );
  });

  it("names the missing permission, never widening the App, when the rules read itself fails", async () => {
    const prs = new FakePullRequests();
    prs.set(PR, { mergeable: false, mergeableState: "blocked" });
    prs.failMerge(PR, 405, "Not mergeable.");
    prs.setRules(PR, {
      unavailable:
        "the GitHub App needs `Metadata: Read-only` to read the branch's rules",
    });
    const err = await ensureMerged(() => prs, [PR]).catch((e) => e);
    expect((err as NotMergeableError).detail.rules).toEqual({
      unavailable:
        "the GitHub App needs `Metadata: Read-only` to read the branch's rules",
    });
    expect(mergeRefusalRawText(err as NotMergeableError)).toContain(
      "the GitHub App needs `Metadata: Read-only` to read the branch's rules",
    );
  });

  it("gives up after a bounded number of reads while mergeable_state stays unknown, reporting it as not yet computed, not as blocked", async () => {
    const prs = new FakePullRequests();
    prs.set(PR, { mergeable: null, mergeableState: "unknown" });
    const waits: number[] = [];
    const err = await ensureMerged(
      () => prs,
      [PR],
      async (ms) => {
        waits.push(ms);
      },
    ).catch((e) => e);
    expect(err).toBeInstanceOf(NotMergeableError);
    expect(waits).toEqual([1000, 1000, 1000]);
    expect((err as NotMergeableError).why).toBe(
      "GitHub has not computed mergeability yet; call again in a moment",
    );
    expect((err as NotMergeableError).detail).toEqual({
      mergeable: null,
      mergeableState: "unknown",
      mergeCall: undefined,
    });
  });

  it("wraps a failed merge call with the last mergeable_state it read and the call's own status and body", async () => {
    const prs = new FakePullRequests();
    prs.set(PR, { mergeable: true, mergeableState: "clean" });
    prs.failMerge(PR, 409, "Head branch was modified.");
    const err = await ensureMerged(() => prs, [PR]).catch((e) => e);
    expect(err).toBeInstanceOf(NotMergeableError);
    expect((err as NotMergeableError).why).toBe(
      "GitHub refused the merge (HTTP 409): Head branch was modified.",
    );
    expect((err as NotMergeableError).detail).toEqual({
      mergeable: true,
      mergeableState: "clean",
      mergeCall: { status: 409, body: "Head branch was modified." },
    });
    expect(prs.merges).toEqual([]);
  });

  it("gives the same answer to the MCP tool and to the view's accept-review action", async () => {
    const prs = new FakePullRequests();
    const repo = repoWith(plan());
    const app = appOver(repo, prs);
    await call(app, "task_open", { nodeId: "P1-N002", step: "execute" });
    await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built.",
      pr: PR,
    });
    prs.set(PR, { mergeable: false, mergeableState: "dirty" });
    const toolAnswer = await call(app, "node_update", {
      nodeId: "P1-N002",
      reason: "accepted",
      stage: "done",
    });
    const viewAnswer = await app.request(
      `/view/${OWNER}/${REPO}/node/P1-N002/action`,
      {
        method: "POST",
        headers: {
          Cookie: validCookie(),
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: "action=accept-review",
      },
    );
    const rawAnswer =
      "GitHub's own answer: mergeable false, mergeable_state dirty.";
    expect(toolAnswer.content[0]!.text).toContain(rawAnswer);
    expect(attributeText(await viewAnswer.text(), "data-error")).toContain(
      rawAnswer,
    );
  });
});

describe("a superseded pull request left out of a node's merge (P2-N146)", () => {
  const PR_OLD = "majodali/project-orchestrator#99";
  const PR_NEW = "majodali/project-orchestrator#101";
  const PR_OTHER_REPO_OLD = "majodali/other-repo#5";
  const PR_OTHER_REPO_NEW = "majodali/other-repo#7";

  // Changed under P2-N255 (D603): this named, per repository, the pull
  // request each later closed execute task's own pull request derived
  // as replacing an earlier one, by close order alone. P2-N255 reads
  // `supersededBy` instead, recorded on the task at the moment of
  // supersession rather than derived, so this now asserts that a task
  // carrying it is read into the map and one without it is not.
  it("maps each closed execute task's pull request to its own `supersededBy`, across repositories, and skips a task carrying none", () => {
    const state: State = {
      schema: 0,
      project: "majodali/project-orchestrator",
      nodes: [],
      decisions: [],
      tasks: [
        task({ id: "T001", node: "P1-N002", pr: PR_OLD, supersededBy: PR_NEW }),
        task({
          id: "T002",
          node: "P1-N002",
          pr: PR_OTHER_REPO_OLD,
          supersededBy: PR_OTHER_REPO_NEW,
        }),
        task({ id: "T003", node: "P1-N002", pr: PR_NEW }),
        task({ id: "T004", node: "P1-N002", pr: PR_OTHER_REPO_NEW }),
        // A task on another node, and an open one, name nothing here.
        task({
          id: "T005",
          node: "P1-N003",
          pr: "majodali/project-orchestrator#8",
          supersededBy: "majodali/project-orchestrator#9",
        }),
        task({ id: "T006", node: "P1-N002", status: "open", pr: null }),
      ],
    };
    expect(supersededPullRequestsOf(state, "P1-N002")).toEqual(
      new Map([
        [PR_OLD, PR_NEW],
        [PR_OTHER_REPO_OLD, PR_OTHER_REPO_NEW],
      ]),
    );
  });

  it("leaves a closed, unmerged pull request out of the merge when `superseded` names what replaced it, and still refuses one it does not name", async () => {
    const prs = new FakePullRequests();
    prs.set(PR_OLD, { open: false, merged: false });
    const result = await ensureMerged(
      () => prs,
      [PR_OLD, PR],
      undefined,
      new Map(),
      new Map([[PR_OLD, PR]]),
    );
    expect(result).toEqual({
      merged: [PR],
      already: [],
      mergeCommits: [{ ref: PR, sha: "m".repeat(40) }],
      leftOut: [{ ref: PR_OLD, replacedBy: PR }],
    });

    const closed = new FakePullRequests();
    closed.set(PR_OLD, { open: false, merged: false });
    await expect(
      ensureMerged(() => closed, [PR_OLD], undefined, new Map(), new Map()),
    ).rejects.toThrow("it was closed without merging");
  });

  async function rework(app: ReturnType<typeof createApp>) {
    await call(app, "task_open", { nodeId: "P1-N002", step: "execute" });
    await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built.",
      pr: PR_OLD,
    });
    await call(app, "task_open", { nodeId: "P1-N004", step: "verify" });
    await call(app, "task_close", {
      taskId: "T002",
      status: "blocked",
      summary: "No tests.",
      report: "The outcome is not met: no tests cover the new code.",
    });
    // The old pull request's branch cannot take a push (P2-N255); the
    // rework opens a new one of its own, and this close marks the old
    // one superseded and closes it on GitHub itself.
    await call(app, "task_open", { nodeId: "P1-N002", step: "execute" });
    return call(app, "task_close", {
      taskId: "T003",
      status: "closed",
      summary: "Opened a new pull request; the old one could not take a push.",
      pr: PR_NEW,
    });
  }

  // Changed under P2-N255 (D603): the service now records the
  // supersession itself, at the rework's own close, rather than
  // leaving a closed-unmerged pull request found only by derivation at
  // the final merge. So `leftOut` at the final verify close is now
  // empty — the superseded pull request is out of the merge set
  // before `ensureMerged` ever sees it — and the journal's own note of
  // the supersession moves to the rework's close.
  it("marks the old pull request superseded and closes it at the rework's own close, and merges only the new one at verify, naming neither as left out", async () => {
    const prs = new FakePullRequests();
    const repo = repoWith(plan());
    const app = appOver(repo, prs);
    const reworked = await rework(app);
    expect(reworked.isError).toBeUndefined();
    expect(reworked.structuredContent!.supersededPullRequest).toBe(PR_OLD);
    expect(prs.closed).toEqual([PR_OLD]);
    expect(prs.comments).toHaveLength(1);
    expect(prs.comments[0]!.ref).toBe(PR_OLD);
    expect(prs.comments[0]!.body).toContain(PR_NEW);
    expect(
      stateAtHead(repo).tasks.find((t) => t.id === "T001")!.supersededBy,
    ).toBe(PR_NEW);
    await call(app, "task_open", { nodeId: "P1-N004", step: "verify" });
    const verified = await call(app, "task_close", {
      taskId: "T004",
      status: "closed",
      summary: "Verified.",
      report: "Checked every criterion by hand, this round.",
    });
    expect(verified.isError).toBeFalsy();
    expect(verified.structuredContent!.merged).toEqual([PR_NEW]);
    expect(verified.structuredContent!.leftOut).toEqual([]);
    expect(prs.merges).toEqual([PR_NEW]);
    expect(stateAtHead(repo).nodes.find((n) => n.id === "P1-N002")!.stage).toBe(
      "done",
    );
    const events = repo.files
      .get(repo.heads.get("main")!)!
      .get(journalPathFor(NOW))!
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { task?: string | null; note?: string });
    const closeLine = events.find((e) => e.note?.startsWith("task_close T003"));
    expect(closeLine!.note).toContain(`${PR_OLD} superseded by ${PR_NEW}`);
    const verifyLine = events.find((e) =>
      e.note?.startsWith("task_close T004"),
    );
    expect(verifyLine!.note).not.toContain("left out");
  });

  it("leaves a still-open superseded pull request out of the merge when GitHub refuses the close, naming the refusal (P2-N255)", async () => {
    const prs = new FakePullRequests();
    const repo = repoWith(plan());
    const app = appOver(repo, prs);
    prs.failCommentOrClose(PR_OLD);
    await call(app, "task_open", { nodeId: "P1-N002", step: "execute" });
    await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built.",
      pr: PR_OLD,
    });
    await call(app, "task_open", { nodeId: "P1-N004", step: "verify" });
    await call(app, "task_close", {
      taskId: "T002",
      status: "blocked",
      summary: "No tests.",
      report: "The outcome is not met: no tests cover the new code.",
    });
    await call(app, "task_open", { nodeId: "P1-N002", step: "execute" });
    const reworked = await call(app, "task_close", {
      taskId: "T003",
      status: "closed",
      summary: "Opened a new pull request; the old one is superseded.",
      pr: PR_NEW,
    });
    expect(reworked.isError).toBeUndefined();
    expect(reworked.structuredContent!.supersededPullRequest).toBe(PR_OLD);
    expect(reworked.structuredContent!.supersedeGithubError).toBeDefined();
    // The record stands even though the GitHub close call was
    // refused: PR_OLD stays open in the fake, but is already out of
    // the merge set.
    expect(
      stateAtHead(repo).tasks.find((t) => t.id === "T001")!.supersededBy,
    ).toBe(PR_NEW);
    expect(prs.closed).toEqual([]);

    await call(app, "task_open", { nodeId: "P1-N004", step: "verify" });
    const verified = await call(app, "task_close", {
      taskId: "T004",
      status: "closed",
      summary: "Verified.",
      report: "Checked every criterion by hand, this round.",
    });
    expect(verified.isError).toBeFalsy();
    expect(verified.structuredContent!.merged).toEqual([PR_NEW]);
    expect(verified.structuredContent!.leftOut).toEqual([]);
    expect(prs.merges).toEqual([PR_NEW]);
  });

  it("continues a needs-judgment round's own pull request and supersedes it the same way, reading its head through the App (P2-N295)", async () => {
    const prs = new FakePullRequests();
    prs.set(PR_OLD, { headSha: "a".repeat(40) });
    const repo = repoWith(plan());
    const app = appOver(repo, prs);
    await call(app, "task_open", { nodeId: "P1-N002", step: "execute" });
    const stopped = await call(app, "task_close", {
      taskId: "T001",
      status: "needs-judgment",
      summary: "Two designs fit; the owner picks.",
      pr: PR_OLD,
      asks: [{ question: "Which design?", options: ["a", "b"], default: "a" }],
    });
    expect(stopped.structuredContent!.decisionsOpened).toEqual(["D001"]);
    // The round that stopped for the owner recorded no head of its own
    // at this close: only an accepted close computes `ref` (P2-N295).
    expect(
      stateAtHead(repo).tasks.find((t) => t.id === "T001")!.ref,
    ).toBeNull();
    // Gated by the open decision, not a hold (the same shape a
    // needs-judgment close with asks takes today).
    expect(
      stateAtHead(repo).nodes.find((n) => n.id === "P1-N002")!.hold,
    ).toBeNull();

    await call(app, "decision_close", {
      decisionId: "D001",
      chosen: "a",
      ownerInstruction: "a",
    });
    const next = await call(app, "task_next", { role: "implementer" });
    expect(next.structuredContent!.next).toMatchObject({
      node: { id: "P1-N002" },
      step: "execute",
      rework: {
        checkNode: null,
        failed: null,
        pullRequests: [{ ref: PR_OLD, head: "a".repeat(40) }],
      },
    });
    expect(
      (next.structuredContent!.next as { rework: { note: string } }).rework
        .note,
    ).toMatch(/stopped for the owner/);
    expect(
      (next.structuredContent!.candidates as Array<{ rework: boolean }>)[0]!
        .rework,
    ).toBe(true);

    await call(app, "task_open", { nodeId: "P1-N002", step: "execute" });
    const continued = await call(app, "task_close", {
      taskId: "T002",
      status: "closed",
      summary:
        "Branched from the stopped round's head; opened a new pull request.",
      pr: PR_NEW,
    });
    expect(continued.isError).toBeUndefined();
    expect(continued.structuredContent!.supersededPullRequest).toBe(PR_OLD);
    expect(prs.closed).toEqual([PR_OLD]);
    expect(prs.comments).toHaveLength(1);
    expect(prs.comments[0]!.ref).toBe(PR_OLD);
    expect(prs.comments[0]!.body).toContain(PR_NEW);
    expect(
      stateAtHead(repo).tasks.find((t) => t.id === "T001")!.supersededBy,
    ).toBe(PR_NEW);
  });

  it("merges on the owner's acceptance in the view the same way, leaving the superseded pull request out", async () => {
    const prs = new FakePullRequests();
    const repo = repoWith(plan());
    const app = appOver(repo, prs);
    await rework(app);
    const res = await app.request(
      `/view/${OWNER}/${REPO}/node/P1-N002/action`,
      {
        method: "POST",
        headers: {
          Cookie: validCookie(),
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: "action=accept-review",
      },
    );
    expect(res.status).toBe(200);
    expect(prs.merges).toEqual([PR_NEW]);
    expect(stateAtHead(repo).nodes.find((n) => n.id === "P1-N002")!.stage).toBe(
      "done",
    );
  });
});

describe("close validated before its pull request is merged (P4-N073)", () => {
  async function built(app: ReturnType<typeof createApp>) {
    await call(app, "task_open", { nodeId: "P1-N002", step: "execute" });
    return call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built.",
      pr: PR,
    });
  }

  /** A 41-word outcome: one more than `OUTCOME_MAX_WORDS`, invariant 4. */
  function tooLongOutcome(): string {
    return Array.from({ length: 41 }, () => "word").join(" ");
  }

  it("refuses a close whose outcome breaks an invariant before any pull request is created or merged (T208)", async () => {
    const prs = new FakePullRequests();
    const state = plan();
    state.nodes[2]!.after = [];
    const repo = repoWith(state);
    const app = appOver(repo, prs);
    await call(app, "task_open", { nodeId: "P1-N003", step: "plan" });
    const before = repo.commits.length;
    const refused = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Planned.",
      outcome: tooLongOutcome(),
      branch: "plan-the-part",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("refused");
    expect(refused.content[0]!.text).toContain("nothing was committed");
    expect(prs.created).toEqual([]);
    expect(prs.merges).toEqual([]);
    // Two commits, not zero: the refused close's own write committed
    // nothing, but the service's own symptom (P5-N113, criterion 6)
    // and the refusal itself (`close-refused`, P5-N101, child 4) are
    // each their own, separate commit.
    expect(repo.commits).toHaveLength(before + 2);
    expect(stateAtHead(repo).tasks.find((t) => t.id === "T001")!.status).toBe(
      "open",
    );
    expect(stateAtHead(repo).improvements).toMatchObject([
      { source: "service", place: { node: "P1-N003" } },
    ]);
  });

  it("refuses a close when the task is no longer open in the state the write reads, and merges nothing", async () => {
    const prs = new FakePullRequests();
    const repo = repoWith(plan());
    const app = appOver(repo, prs);
    await built(app);
    await call(app, "task_open", { nodeId: "P1-N004", step: "verify" });
    const before = repo.commits.length;
    // Between task_close's own read (for the base-scope check) and the
    // write's fresh read, T002 is closed elsewhere: task_next can
    // close a task open past the time limit as stale. T002's close
    // would merge PR (mergesAtClose on a verify step), so a merge
    // based on this stale read, taken before the race, would be wrong.
    // `afterResolve` fires after a resolution captures its sha, so its
    // effect is visible starting the *next* resolution: triggering it
    // on the handler's own preliminary read (resolveCalls 1) is what
    // makes the write's own first read (resolveCalls 2) see the race.
    let resolves = 0;
    repo.afterResolve = () => {
      resolves += 1;
      if (resolves === 1) {
        const headSha = repo.heads.get("main")!;
        const raced = JSON.parse(
          repo.files.get(headSha)!.get("orchestration/state.json")!,
        ) as State;
        raced.tasks.find((t) => t.id === "T002")!.status = "stale";
        raced.tasks.find((t) => t.id === "T002")!.closed =
          "2026-11-19T00:00:00Z";
        const racedSha = "f".repeat(39) + "2";
        repo.setFile(racedSha, "orchestration/state.json", stateJson(raced));
        repo.heads.set("main", racedSha);
      }
    };
    const refused = await call(app, "task_close", {
      taskId: "T002",
      status: "closed",
      summary: "Meets its outcome.",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("T002 is stale, not open");
    expect(prs.merges).toEqual([]);
    // Two commits for the refusal, beyond the refused close's own
    // zero: the service's own symptom (P5-N113, criterion 6) and
    // `close-refused` (P5-N101, child 4), as the invariant-violation
    // refusal above also gets.
    expect(repo.commits).toHaveLength(before + 2);
    expect(stateAtHead(repo).improvements).toMatchObject([
      { source: "service", place: { node: "P1-N004" } },
    ]);
  });

  it("runs the merge step once per close even when the branch moves and the write retries", async () => {
    const prs = new FakePullRequests();
    const state = plan();
    state.nodes[2]!.after = [];
    const repo = repoWith(state);
    const app = appOver(repo, prs);
    await call(app, "task_open", { nodeId: "P1-N003", step: "plan" });

    // Someone else commits (to the journal only, so the state the
    // write reads on retry still validates) between the write's read
    // and its first commit attempt, once.
    const original = repo.commitFiles.bind(repo);
    let moved = false;
    repo.commitFiles = async (request) => {
      if (!moved) {
        moved = true;
        await original({
          branch: "main",
          expectedHeadSha: request.expectedHeadSha,
          message: "someone else",
          files: new Map([["orchestration/journal.jsonl", "{}\n"]]),
        });
      }
      return original(request);
    };

    const commitsBefore = repo.commits.length;
    const planned = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Planned.",
      outcome: "The part is planned.",
      branch: "plan-the-part",
    });
    expect(planned.isError).toBeUndefined();
    // One pull request created and merged, not two: the step did not
    // run again on the retried attempt.
    expect(prs.created).toHaveLength(1);
    expect(prs.merges).toHaveLength(1);
    expect(planned.structuredContent).toMatchObject({
      pr: "majodali/project-orchestrator#901",
      merged: ["majodali/project-orchestrator#901"],
    });
    // The someone-else commit, then the real one, then the merge
    // watch's own journal line (P2-N080).
    expect(repo.commits).toHaveLength(commitsBefore + 3);
  });

  it("names the merged pull request in the refusal when a later attempt's trial finds a violation after the step ran", async () => {
    const prs = new FakePullRequests();
    const repo = repoWith(plan());
    const app = appOver(repo, prs);
    await built(app);
    await call(app, "task_open", { nodeId: "P1-N004", step: "verify" });

    // Between the merge (the step, in the write's first attempt) and
    // that attempt's commit, someone else's commit lands and breaks an
    // invariant the write's retried trial then catches.
    const original = repo.commitFiles.bind(repo);
    let moved = false;
    repo.commitFiles = async (request) => {
      if (!moved) {
        moved = true;
        const raced = JSON.parse(
          repo.files
            .get(request.expectedHeadSha)!
            .get("orchestration/state.json")!,
        ) as State;
        raced.nodes.find((n) => n.id === "P2-N002")!.outcome = tooLongOutcome();
        const racedSha = "f".repeat(39) + "3";
        repo.setFile(racedSha, "orchestration/state.json", stateJson(raced));
        repo.heads.set("main", racedSha);
      }
      return original(request);
    };

    const refused = await call(app, "task_close", {
      taskId: "T002",
      status: "closed",
      summary: "Meets its outcome.",
      report: "Checked every criterion by hand: it meets its outcome.",
    });
    expect(refused.isError).toBe(true);
    expect(prs.merges).toEqual([PR]);
    expect(refused.content[0]!.text).toContain(
      "nothing from this write was committed",
    );
    expect(refused.content[0]!.text).toContain(PR);
  });

  it("names the merged pull request in the view's refusal page the same way", async () => {
    const prs = new FakePullRequests();
    const repo = repoWith(plan());
    const app = appOver(repo, prs);
    await built(app);

    const original = repo.commitFiles.bind(repo);
    let moved = false;
    repo.commitFiles = async (request) => {
      if (!moved) {
        moved = true;
        const raced = JSON.parse(
          repo.files
            .get(request.expectedHeadSha)!
            .get("orchestration/state.json")!,
        ) as State;
        raced.nodes.find((n) => n.id === "P2-N002")!.outcome = tooLongOutcome();
        const racedSha = "f".repeat(39) + "4";
        repo.setFile(racedSha, "orchestration/state.json", stateJson(raced));
        repo.heads.set("main", racedSha);
      }
      return original(request);
    };

    const res = await app.request(
      `/view/${OWNER}/${REPO}/node/P1-N002/action`,
      {
        method: "POST",
        headers: {
          Cookie: validCookie(),
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: "action=accept-review",
      },
    );
    expect(res.status).toBe(422);
    const text = await res.text();
    expect(prs.merges).toEqual([PR]);
    expect(attributeText(text, "data-error")).toContain(
      "Nothing from this write was committed",
    );
    expect(attributeText(text, "data-error")).toContain(PR);
  });
});

describe("GithubAppPullRequests", () => {
  it("reads, merges with the head it read, and opens a pull request into the default branch", async () => {
    const calls: Array<{ method: string; path: string; body?: unknown }> = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const path = new URL(String(input)).pathname;
      const method = init?.method ?? "GET";
      calls.push({
        method,
        path,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (path.endsWith("/pulls/40") && method === "GET") {
        return Response.json({
          state: "open",
          merged: false,
          draft: false,
          mergeable: true,
          mergeable_state: "clean",
          head: { sha: "abc" },
          base: { ref: "main" },
        });
      }
      if (path.endsWith("/pulls/40/merge")) return Response.json({ sha: "m1" });
      if (path === "/repos/majodali/project-orchestrator")
        return Response.json({ default_branch: "main" });
      if (path.endsWith("/pulls") && method === "POST")
        return Response.json({ number: 41 }, { status: 201 });
      return new Response("no", { status: 403 });
    });
    const client = new GithubAppPullRequests(
      async () => "fake-token",
      fetchImpl,
    );
    expect(await client.get(PR)).toEqual({
      ref: PR,
      open: true,
      merged: false,
      draft: false,
      mergeable: true,
      mergeableState: "clean",
      headSha: "abc",
      baseRef: "main",
      mergeCommitSha: null,
    });
    expect(await client.merge(PR, "abc")).toEqual({ sha: "m1" });
    expect(calls[1]).toEqual({
      method: "PUT",
      path: "/repos/majodali/project-orchestrator/pulls/40/merge",
      body: { sha: "abc", merge_method: "merge" },
    });
    expect(
      await client.create({
        repo: "majodali/project-orchestrator",
        branch: "a-branch",
        title: "t",
        body: "b",
      }),
    ).toBe("majodali/project-orchestrator#41");
    expect(calls[3]!.body).toEqual({
      head: "a-branch",
      base: "main",
      title: "t",
      body: "b",
    });
    await expect(client.get("majodali/other#1")).rejects.toThrow(
      "the GitHub App needs `Pull requests: Read and write`",
    );
  });

  it("reads a branch's rules and each applying ruleset's bypass answer, bounded (P2-N165)", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === "/repos/majodali/project-orchestrator/rules/branches/main") {
        return Response.json([
          { type: "deletion", ruleset_id: 1 },
          { type: "non_fast_forward", ruleset_id: 1 },
        ]);
      }
      if (path === "/repos/majodali/project-orchestrator/rulesets/1") {
        return Response.json({
          name: "MainProtection",
          current_user_can_bypass: "never",
        });
      }
      return new Response("no", { status: 404 });
    });
    const client = new GithubAppPullRequests(
      async () => "fake-token",
      fetchImpl,
    );
    expect(await client.rulesForBranch(PR, "main")).toEqual({
      rules: [
        {
          type: "deletion",
          rulesetId: 1,
          rulesetName: "MainProtection",
          canBypass: "never",
        },
        {
          type: "non_fast_forward",
          rulesetId: 1,
          rulesetName: "MainProtection",
          canBypass: "never",
        },
      ],
      omitted: 0,
    });
  });

  it("names the missing permission rather than widening the App, when a rules read answers 403 (P2-N165, criterion 1)", async () => {
    const branchRulesForbidden = new GithubAppPullRequests(
      async () => "fake-token",
      vi.fn<typeof fetch>(async () => new Response("no", { status: 403 })),
    );
    expect(await branchRulesForbidden.rulesForBranch(PR, "main")).toEqual({
      unavailable:
        "the GitHub App needs `Metadata: Read-only` to read the branch's rules",
    });
    const rulesetForbidden = new GithubAppPullRequests(
      async () => "fake-token",
      vi.fn<typeof fetch>(async (input) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith("/rules/branches/main")) {
          return Response.json([{ type: "deletion", ruleset_id: 1 }]);
        }
        return new Response("no", { status: 403 });
      }),
    );
    expect(await rulesetForbidden.rulesForBranch(PR, "main")).toEqual({
      unavailable:
        "the GitHub App needs `Metadata: Read-only` to read a ruleset's bypass answer",
    });
  });

  it("reads a repository's default branch (P6-N005, child A2, The GitHub reads)", async () => {
    const client = new GithubAppPullRequests(
      async () => "fake-token",
      vi.fn<typeof fetch>(async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/repos/majodali/project-orchestrator") {
          return Response.json({ default_branch: "main" });
        }
        return new Response("no", { status: 404 });
      }),
    );
    expect(await client.defaultBranch("majodali/project-orchestrator")).toBe(
      "main",
    );
  });

  it("reads every page of a pull request's changed files, a rename carrying both paths (P6-N005, child A2)", async () => {
    const calls: string[] = [];
    const client = new GithubAppPullRequests(
      async () => "fake-token",
      vi.fn<typeof fetch>(async (input) => {
        const url = new URL(String(input));
        calls.push(url.pathname + url.search);
        if (!url.pathname.endsWith("/pulls/40/files")) {
          return new Response("no", { status: 404 });
        }
        const page = url.searchParams.get("page");
        if (page === "1") {
          const page1 = Array.from({ length: 100 }, (_, i) => ({
            filename: `src/file${i}.ts`,
          }));
          return Response.json(page1);
        }
        return Response.json([
          { filename: "src/renamed.ts", previous_filename: "src/old.ts" },
        ]);
      }),
    );
    const files = await client.changedFiles(PR);
    expect(files).toHaveLength(101);
    expect(files[100]).toEqual({
      filename: "src/renamed.ts",
      previousFilename: "src/old.ts",
    });
    expect(calls).toEqual([
      "/repos/majodali/project-orchestrator/pulls/40/files?per_page=100&page=1",
      "/repos/majodali/project-orchestrator/pulls/40/files?per_page=100&page=2",
    ]);
  });

  it("refuses more than the endpoint's cap of changed files, naming it (RU-013)", async () => {
    const client = new GithubAppPullRequests(
      async () => "fake-token",
      vi.fn<typeof fetch>(async () => {
        const page = Array.from({ length: 100 }, (_, i) => ({
          filename: `f${i}.ts`,
        }));
        return Response.json(page);
      }),
    );
    await expect(client.changedFiles(PR)).rejects.toThrow(
      "changed more than 3000 files",
    );
  });
});

describe("what a session is told", () => {
  it("sends the loop's protocol as the server's instructions, and lists these tools", async () => {
    const app = appOver(repoWith(plan()));
    const init = await rpc(app, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    expect(init.result.instructions).toBe(SERVER_INSTRUCTIONS);
    for (const word of [
      "task_next",
      "task_open",
      "task_close",
      "node_remove",
      "Never edit",
      "Pass the repository you are working in, and it answers only that repository's steps",
    ]) {
      expect(SERVER_INSTRUCTIONS).toContain(word);
    }
    const tools = await rpc(app, "tools/list", {});
    const toolNames = (tools.result.tools as { name: string }[])
      .map((tool) => tool.name)
      .sort();
    // Each tool here, one per line, so two pull requests that each add a
    // tool touch different lines and conflict at merge instead of one
    // silently overwriting the other's count (P2-N280).
    expect(toolNames).toEqual([
      "criteria_from_notes",
      "decision_close",
      "decision_open",
      "fence_add",
      "flow_set",
      "flows_read",
      "highlights_set",
      "improvement_add",
      "improvement_close",
      "improvement_group",
      "line_order_set",
      "line_set",
      "measures_read",
      "merge_rule_check",
      "node_add",
      "node_remove",
      "node_update",
      "open_decisions",
      "plan_read",
      "preview_read",
      "preview_reserve",
      "project_reset",
      "review_confirm_read",
      "review_due_check",
      "run_read",
      "service_identity",
      "service_ops_read",
      "task_check_quiet",
      "task_close",
      "task_cost",
      "task_next",
      "task_open",
      "task_progress",
      "wake_mailbox_probe",
      "watch_cancel",
      "watch_check_quiet",
      "watch_list",
      "watch_set",
    ]);
  });
});

describe("the commit's check status in the view", () => {
  it("summarizes check runs: failing names the checks, running and passing say so", () => {
    expect(summarizeCheckRuns([])).toEqual({ state: "none", failing: [] });
    expect(
      summarizeCheckRuns([
        { name: "Tests", status: "completed", conclusion: "success" },
        { name: "Form check", status: "completed", conclusion: "failure" },
        { name: "Lint", status: "in_progress", conclusion: null },
      ]),
    ).toEqual({ state: "failing", failing: ["Form check"] });
    expect(
      summarizeCheckRuns([
        { name: "Tests", status: "queued", conclusion: null },
      ]).state,
    ).toBe("running");
    expect(
      summarizeCheckRuns([
        { name: "Tests", status: "completed", conclusion: "success" },
        { name: "Docs", status: "completed", conclusion: "skipped" },
      ]).state,
    ).toBe("passing");
  });

  it("shows the status in the header, and says unavailable when it cannot be read", async () => {
    const repo = repoWith(plan());
    const store = new StateStore({
      reader: repo,
      writer: repo,
      now: () => NOW,
    });
    const page = async (checks: {
      summary: () => Promise<{ state: "failing"; failing: string[] }>;
    }) => {
      const app = createApp({
        view: { reader: repo, store, checks, now: () => NOW },
      });
      const res = await app.request(`/view/${OWNER}/${REPO}`, {
        headers: { Cookie: validCookie() },
      });
      return res.text();
    };
    const failing = await page({
      summary: async () => ({ state: "failing", failing: ["State check"] }),
    });
    expect(failing).toContain('data-checks="failing"');
    expect(attributeText(failing, "data-checks")).toBe("failing: State check");
    const unavailable = await page({
      summary: async () => {
        throw new Error("HTTP 403");
      },
    });
    expect(attributeText(unavailable, "data-checks")).toBe("unavailable");
  });
});

describe("highlights_set", () => {
  it("stores the text, the time and the session with no open task, replacing a previous record and keeping each in the journal", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const first = await call(app, "highlights_set", {
      text: "Shipped the rebuild's milestone 4.",
      session: "session_01first",
    });
    expect(first.isError).toBeUndefined();
    let s = stateAtHead(repo);
    expect(s.highlights).toEqual({
      text: "Shipped the rebuild's milestone 4.",
      at: NOW.toISOString().replace(/\.\d{3}Z$/, "Z"),
      session: "session_01first",
      sha: SHA_A,
    });
    expect(checkState(s).findings).toEqual([]);
    expect(isCanonical(repo)).toBe(true);

    const shaAfterFirst = repo.heads.get("main")!;
    const second = await call(app, "highlights_set", {
      text: "Milestone 5 under way.",
      session: "session_02second",
    });
    expect(second.isError).toBeUndefined();
    s = stateAtHead(repo);
    expect(s.highlights).toEqual({
      text: "Milestone 5 under way.",
      at: NOW.toISOString().replace(/\.\d{3}Z$/, "Z"),
      session: "session_02second",
      sha: shaAfterFirst,
    });
    expect(isCanonical(repo)).toBe(true);

    const journal = repo.files
      .get(repo.heads.get("main")!)!
      .get(journalPathFor(NOW))!;
    const notes = journal
      .trim()
      .split("\n")
      .map((l) => (JSON.parse(l) as { note: string }).note);
    expect(notes).toEqual([
      "highlights_set: 34 character(s)",
      "highlights_set: 22 character(s)",
    ]);
  });

  it("refuses text over the 1,200 character bound, and commits nothing", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const result = await call(app, "highlights_set", {
      text: "x".repeat(1201),
      session: "session_x",
    });
    expect(result.isError).toBe(true);
    expect(repo.commits).toHaveLength(0);
  });
});

describe("improvement_add (P5-N111, criteria 1 and 2)", () => {
  it("appends one entry, minted IE-1 upward, with no open task and changing no node, task or decision", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const before = stateAtHead(repo);
    const first = await call(app, "improvement_add", {
      place: { node: "P1-N002" },
      text: "The owner's notice: this step took three tries.",
      source: "owner",
      session: "the owner, in the view",
    });
    expect(first.isError).toBeUndefined();
    let s = stateAtHead(repo);
    expect(s.improvements).toEqual([
      {
        id: "IE-1",
        at: NOW.toISOString().replace(/\.\d{3}Z$/, "Z"),
        source: "owner",
        by: "the owner, in the view",
        place: { node: "P1-N002" },
        text: "The owner's notice: this step took three tries.",
      },
    ]);
    // `stateSchema.parse` fills in defaults such as a node's
    // `nextStep` (P2-N071, F9) that every write already bakes into
    // the file it reads; normalizing both sides isolates what this
    // call itself changed.
    const normalizedBefore = stateSchema.parse(before);
    expect(s.nodes).toEqual(normalizedBefore.nodes);
    expect(s.tasks).toEqual(normalizedBefore.tasks);
    expect(s.decisions).toEqual(normalizedBefore.decisions);
    expect(checkState(s).findings).toEqual([]);
    expect(isCanonical(repo)).toBe(true);

    const second = await call(app, "improvement_add", {
      place: { tool: "fire" },
      text: "A bare fire on this node.",
      source: "service",
      session: "the service",
    });
    expect(second.isError).toBeUndefined();
    s = stateAtHead(repo);
    expect(s.improvements!.map((e) => e.id)).toEqual(["IE-1", "IE-2"]);
  });

  it("refuses a place naming more than one of node, decision, task, page or tool", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const result = await call(app, "improvement_add", {
      place: { node: "P1-N002", tool: "fire" },
      text: "Ambiguous place.",
      source: "service",
      session: "the service",
    });
    expect(result.isError).toBe(true);
    expect(repo.commits).toHaveLength(0);
  });
});

describe("task_close faults (P5-N111, criterion 4)", () => {
  it("writes each fault as an improvement entry on the task's own node, source session, and stores none on the task", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N002", step: "execute" });
    const result = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built, with one process fault seen along the way.",
      pr: PR,
      faults: [{ kind: "process", text: "The fire check retried twice." }],
      session: "session_implementer",
    });
    expect(result.isError).toBeUndefined();
    const s = stateAtHead(repo);
    expect(s.improvements).toEqual([
      {
        id: "IE-1",
        at: NOW.toISOString().replace(/\.\d{3}Z$/, "Z"),
        source: "session",
        by: "session_implementer",
        place: { node: "P1-N002" },
        text: "The fire check retried twice.",
      },
    ]);
    expect(s.tasks.find((t) => t.id === "T001")!.findings).toBeUndefined();
    expect(checkState(s).findings).toEqual([]);
    expect(isCanonical(repo)).toBe(true);
  });

  it("a close with no faults is accepted and counted as none", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N002", step: "execute" });
    const result = await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built, no friction seen.",
      pr: PR,
      session: "session_implementer",
    });
    expect(result.isError).toBeUndefined();
    expect(stateAtHead(repo).improvements).toBeUndefined();
  });
});

describe("improvement_group (P5-N101, child 5, criteria 8 and 9)", () => {
  function repoWithSettings(
    state: State,
    settings?: Record<string, unknown>,
  ): FakeRepository {
    const repo = repoWith(state);
    if (settings !== undefined) {
      repo.setFile(
        SHA_A,
        "orchestration/orchestrator.json",
        JSON.stringify(settings),
      );
    }
    return repo;
  }

  async function addEntry(
    app: ReturnType<typeof createApp>,
    text: string,
    place: Record<string, unknown> = { node: "P1-N002" },
  ): Promise<string> {
    const added = await call(app, "improvement_add", {
      place,
      text,
      source: "owner",
      session: "the owner, in the view",
    });
    if (added.isError) {
      throw new Error(`improvement_add failed: ${added.content[0]?.text}`);
    }
    return (added.structuredContent as { entry: string }).entry;
  }

  it("leaves one entry ungrouped of a node below the threshold", async () => {
    const repo = repoWithSettings(plan(), {
      improve: { causeParent: "P1-N001" },
    });
    const app = appOver(repo);
    const id = await addEntry(app, "The fire check retried once.");
    const result = await call(app, "improvement_group", {
      entryIds: [id],
      cause: "fire-retry",
      reason: "The fire check keeps retrying on this node.",
      session: "session_triager",
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      cause: "fire-retry",
      entries: [id],
      node: null,
      nodeCreated: false,
      causeParentMissing: false,
      reviewDueNow: false,
    });
    const s = stateAtHead(repo);
    expect(s.improvements).toEqual([
      expect.objectContaining({
        id,
        cause: "fire-retry",
        causeReason: "The fire check keeps retrying on this node.",
      }),
    ]);
    expect(s.improvements![0].node).toBeUndefined();
    expect(checkState(s).findings).toEqual([]);
    expect(isCanonical(repo)).toBe(true);
  });

  it("proposes exactly one node, identified and start: approve, once a cause repeats, naming it on both entries", async () => {
    const repo = repoWithSettings(plan(), {
      improve: { causeParent: "P1-N001" },
    });
    const app = appOver(repo);
    const first = await addEntry(app, "The fire check retried once.");
    const second = await addEntry(app, "The fire check retried again.");
    const result = await call(app, "improvement_group", {
      entryIds: [first, second],
      cause: "fire-retry",
      reason: "The fire check keeps retrying on this node.",
      session: "session_triager",
    });
    expect(result.isError).toBeUndefined();
    const content = result.structuredContent as {
      node: string;
      nodeCreated: boolean;
    };
    expect(content.nodeCreated).toBe(true);
    expect(content.node).toMatch(/^P1-N\d+$/);
    const s = stateAtHead(repo);
    const proposed = s.nodes.find((n) => n.id === content.node)!;
    expect(proposed).toMatchObject({
      parent: "P1-N001",
      stage: "identified",
      start: "approve",
      title: "Repeat cause: fire-retry",
    });
    for (const entry of s.improvements!) {
      expect(entry.node).toBe(content.node);
      expect(entry.cause).toBe("fire-retry");
    }
    expect(checkState(s).findings).toEqual([]);
    expect(isCanonical(repo)).toBe(true);
  });

  it("reuses the node an earlier call already proposed for the same cause", async () => {
    const repo = repoWithSettings(plan(), {
      improve: { causeParent: "P1-N001" },
    });
    const app = appOver(repo);
    const first = await addEntry(app, "The fire check retried once.");
    const second = await addEntry(app, "The fire check retried again.");
    const firstCall = await call(app, "improvement_group", {
      entryIds: [first, second],
      cause: "fire-retry",
      reason: "The fire check keeps retrying on this node.",
      session: "session_triager",
    });
    const nodeId = (firstCall.structuredContent as { node: string }).node;

    const third = await addEntry(app, "A third fire retry on this node.");
    const secondCall = await call(app, "improvement_group", {
      entryIds: [third],
      cause: "fire-retry",
      reason: "The fire check keeps retrying on this node.",
      session: "session_triager",
    });
    expect(secondCall.isError).toBeUndefined();
    expect(secondCall.structuredContent).toMatchObject({
      node: nodeId,
      nodeCreated: false,
    });
    const s = stateAtHead(repo);
    expect(
      s.nodes.filter((n) => n.title === "Repeat cause: fire-retry"),
    ).toHaveLength(1);
    expect(s.improvements!.every((e) => e.node === nodeId)).toBe(true);
  });

  it("answers causeParentMissing and proposes no node when improve.causeParent is not set", async () => {
    const repo = repoWithSettings(plan());
    const app = appOver(repo);
    const first = await addEntry(app, "The fire check retried once.");
    const second = await addEntry(app, "The fire check retried again.");
    const result = await call(app, "improvement_group", {
      entryIds: [first, second],
      cause: "fire-retry",
      reason: "The fire check keeps retrying on this node.",
      session: "session_triager",
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      node: null,
      nodeCreated: false,
      causeParentMissing: true,
    });
    const s = stateAtHead(repo);
    expect(s.nodes.some((n) => n.title.startsWith("Repeat cause:"))).toBe(
      false,
    );
  });

  it("proposes a node for a single entry whose place stopped a task, and marks a review due now", async () => {
    const withBlockedTask: State = {
      ...plan(),
      tasks: [
        task({
          id: "T001",
          node: "P1-N002",
          status: "blocked",
        }),
      ],
    };
    const repo = repoWithSettings(withBlockedTask, {
      improve: { causeParent: "P1-N001" },
    });
    repo.setFile(SHA_A, journalPathFor(NOW), "");
    const app = appOver(repo);
    const entry = await addEntry(app, "This stopped the task.", {
      task: "T001",
    });
    const result = await call(app, "improvement_group", {
      entryIds: [entry],
      cause: "task-stopper",
      reason: "This kind of entry keeps blocking its task.",
      session: "session_triager",
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      nodeCreated: true,
      reviewDueNow: true,
    });
    const journalText = repo.files
      .get(repo.heads.get("main")!)!
      .get(journalPathFor(NOW))!;
    expect(journalText).toContain('"event":"review-due"');
    expect(journalText).toContain('"cause":"task-stopper"');
  });

  it("refuses naming the entry when one is not open", async () => {
    const repo = repoWithSettings(plan(), {
      improve: { causeParent: "P1-N001" },
    });
    const app = appOver(repo);
    const result = await call(app, "improvement_group", {
      entryIds: ["IE-9"],
      cause: "fire-retry",
      reason: "No such entry.",
      session: "session_triager",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("IE-9");
    expect(repo.commits).toHaveLength(0);
  });

  it("refuses moving an entry already grouped under a different cause", async () => {
    const repo = repoWithSettings(plan(), {
      improve: { causeParent: "P1-N001" },
    });
    const app = appOver(repo);
    const id = await addEntry(app, "The fire check retried once.");
    await call(app, "improvement_group", {
      entryIds: [id],
      cause: "fire-retry",
      reason: "The fire check keeps retrying on this node.",
      session: "session_triager",
    });
    const result = await call(app, "improvement_group", {
      entryIds: [id],
      cause: "something-else",
      reason: "A different reading.",
      session: "session_triager",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("fire-retry");
  });
});

describe("review_due_check (P5-N101, child 6)", () => {
  function repoWithSettings(
    state: State,
    settings?: Record<string, unknown>,
  ): FakeRepository {
    const repo = repoWith(state);
    if (settings !== undefined) {
      repo.setFile(
        SHA_A,
        "orchestration/orchestrator.json",
        JSON.stringify(settings),
      );
    }
    return repo;
  }

  it("adds no node and warns, naming the project, when reviewParent is unset", async () => {
    const repo = repoWithSettings(plan());
    const app = appOver(repo);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await call(app, "review_due_check", {
      session: "session_triager",
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      due: true,
      node: null,
      nodeCreated: false,
      reviewParentMissing: true,
    });
    expect(repo.commits).toHaveLength(0);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("majodali/project-orchestrator"),
    );
    warn.mockRestore();
  });

  it("adds the review node, specified under reviewParent with criteria set, the first time it is due", async () => {
    const repo = repoWithSettings(plan(), {
      improve: { reviewParent: "P1-N001" },
    });
    const app = appOver(repo);
    const result = await call(app, "review_due_check", {
      session: "session_triager",
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      due: true,
      nodeCreated: true,
    });
    const s = stateAtHead(repo);
    const added = s.nodes.find(
      (n) => n.id === (result.structuredContent as { node: string }).node,
    )!;
    expect(added).toMatchObject({
      parent: "P1-N001",
      title: "The weekly improvement review",
      stage: "specified",
      nextStep: "execute",
    });
    expect(added.criteria).toHaveLength(5);
    expect(checkState(s).findings).toEqual([]);
    expect(isCanonical(repo)).toBe(true);
  });

  it("proposes no second node while one already stands open under reviewParent", async () => {
    const repo = repoWithSettings(plan(), {
      improve: { reviewParent: "P1-N001" },
    });
    const app = appOver(repo);
    const first = await call(app, "review_due_check", {
      session: "session_triager",
    });
    const firstNode = (first.structuredContent as { node: string }).node;
    const second = await call(app, "review_due_check", {
      session: "session_triager",
    });
    expect(second.structuredContent).toMatchObject({
      due: true,
      node: firstNode,
      nodeCreated: false,
    });
    expect(repo.commits).toHaveLength(1);
  });

  it("is not due again inside the interval after the review node is done", async () => {
    const withDoneReview: State = {
      ...plan(),
      nodes: [
        ...plan().nodes,
        node({
          id: "P1-N004",
          title: "The weekly improvement review",
          stage: "done",
          parent: "P1-N001",
          done: "2026-12-07",
        }),
      ],
    };
    const repo = repoWithSettings(withDoneReview, {
      improve: { reviewParent: "P1-N001" },
    });
    const app = appOver(repo);
    const result = await call(app, "review_due_check", {
      session: "session_triager",
    });
    expect(result.structuredContent).toMatchObject({ due: false, node: null });
    expect(repo.commits).toHaveLength(0);
  });
});

describe("improvement_close (P5-N101, child 6, criterion 7)", () => {
  it("drops an open entry from the state file, its record standing in the journal", async () => {
    const repo = repoWith(plan());
    repo.setFile(SHA_A, journalPathFor(NOW), "");
    const app = appOver(repo);
    const added = await call(app, "improvement_add", {
      place: { node: "P1-N002" },
      text: "Friction, now reviewed.",
      source: "owner",
      session: "the owner, in the view",
    });
    const entryId = (added.structuredContent as { entry: string }).entry;
    const result = await call(app, "improvement_close", {
      entryId,
      reason: "Read by this week's review; no figure to move.",
      session: "session_implementer",
      ownerInstruction: AS_OWNER,
    });
    expect(result.isError).toBeUndefined();
    const s = stateAtHead(repo);
    expect(s.improvements ?? []).toEqual([]);
    expect(checkState(s).findings).toEqual([]);
    expect(isCanonical(repo)).toBe(true);
    const journalText = repo.files
      .get(repo.heads.get("main")!)!
      .get(journalPathFor(NOW))!;
    expect(journalText).toContain("improvement_close IE-1");
    expect(journalText).toContain("Friction, now reviewed.");

    // The identifier is retired, never reused (invariant 1).
    const second = await call(app, "improvement_add", {
      place: { node: "P1-N002" },
      text: "A later entry.",
      source: "owner",
      session: "the owner, in the view",
    });
    expect((second.structuredContent as { entry: string }).entry).toBe("IE-2");
  });

  it("refuses naming the entry when it is not open", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const result = await call(app, "improvement_close", {
      entryId: "IE-9",
      reason: "No such entry.",
      ownerInstruction: AS_OWNER,
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("IE-9");
    expect(repo.commits).toHaveLength(0);
  });

  it("refuses without the open task it names, with no ownerInstruction", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const added = await call(app, "improvement_add", {
      place: { node: "P1-N002" },
      text: "Friction.",
      source: "owner",
      session: "the owner, in the view",
    });
    const entryId = (added.structuredContent as { entry: string }).entry;
    const body = await rpc(app, "tools/call", {
      name: "improvement_close",
      arguments: { entryId, reason: "No task given." },
    });
    const result = body.result as { isError?: boolean };
    expect(result.isError).toBe(true);
  });
});

describe("task_cost", () => {
  it("records measured tokens by type, the model and the source on a closed task, and a later record replaces it", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N002", step: "execute" });
    await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built.",
    });
    expect(stateAtHead(repo).tasks[0]!.costSource).toBeUndefined();
    const first = await call(app, "task_cost", {
      taskId: "T001",
      tokensIn: 1200,
      tokensOut: 300,
      cacheRead: 90000,
      cacheWrite: 15000,
      model: "recorded-model",
      source: "transcript",
      session: "the hook",
    });
    expect(first.isError).toBeUndefined();
    // The first cost record on a task appends `costSource`, and
    // `formatState` writes it where the schema declares it, right
    // after `tokens`, whatever order the keys were assigned in
    // (P4-N054, and P4-N057, which moved the ordering there).
    expect(isCanonical(repo)).toBe(true);
    let t = stateAtHead(repo).tasks[0]!;
    expect(t.tokens).toEqual({
      in: 1200,
      out: 300,
      cacheRead: 90000,
      cacheWrite: 15000,
    });
    expect(t.costSource).toBe("transcript");
    expect(t.model).toBe("recorded-model");
    expect(t.status).toBe("closed");
    expect(
      repo.files.get(repo.heads.get("main")!)!.get(journalPathFor(NOW)),
    ).toContain(
      "task_cost T001: 1200 in, 300 out, 90000 cache read, 15000 cache write, recorded-model (transcript)",
    );
    await call(app, "task_cost", {
      taskId: "T001",
      tokensIn: 2000,
      tokensOut: 500,
      source: "headless",
    });
    t = stateAtHead(repo).tasks[0]!;
    expect(t.tokens).toEqual({ in: 2000, out: 500 });
    expect(t.costSource).toBe("headless");
    expect(checkState(stateAtHead(repo)).findings).toEqual([]);
    // costSource already existed, so this second record only changes
    // its value, never its position: still canonical.
    expect(isCanonical(repo)).toBe(true);
    const page = await app.request(`/view/${OWNER}/${REPO}/task/T001`, {
      headers: { Cookie: validCookie() },
    });
    expect(await page.text()).toContain("2000 in, 500 out (headless)");
  });

  it("marks tokens given at task_close as reported, and refuses an unknown task", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N002", step: "execute" });
    await call(app, "task_close", {
      taskId: "T001",
      status: "closed",
      summary: "Built.",
      tokensIn: 10,
      tokensOut: 5,
    });
    expect(stateAtHead(repo).tasks[0]!.costSource).toBe("reported");
    // task_close's own fallback appends the same field.
    expect(isCanonical(repo)).toBe(true);
    const missing = await call(app, "task_cost", {
      taskId: "T999",
      tokensIn: 1,
      tokensOut: 1,
      source: "transcript",
    });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]!.text).toBe("no task T999");
  });
});

describe("a session's write needs a task", () => {
  const raw = (
    app: ReturnType<typeof createApp>,
    name: string,
    args: Record<string, unknown>,
  ) =>
    rpc(app, "tools/call", { name, arguments: args }).then(
      (b) =>
        b.result as {
          isError?: boolean;
          structuredContent?: Record<string, unknown>;
          content: Array<{ text: string }>;
        },
    );

  it("refuses every node and decision write that names neither a task nor the owner's instruction, and commits nothing", async () => {
    const state = plan();
    state.decisions.push(
      decision({
        id: "D001",
        node: "P1-N002",
        question: "Which?",
        default: "a",
      }),
    );
    const repo = repoWith(state);
    const app = appOver(repo);
    const attempts: Array<[string, Record<string, unknown>]> = [
      ["node_update", { nodeId: "P1-N002", reason: "x", note: "edited" }],
      ["node_update", { nodeId: "P1-N002", reason: "x", stage: "done" }],
      ["node_add", { parentId: "P1-N001", title: "A new part", outcome: null }],
      ["node_remove", { nodeId: "P1-N003", reason: "x" }],
      ["decision_open", { nodeId: "P1-N002", question: "Why?", default: "b" }],
      ["decision_close", { decisionId: "D001", chosen: "a" }],
      [
        "node_update",
        { nodeId: "P1-N002", reason: "x", note: "n", ownerInstruction: "   " },
      ],
    ];
    for (const [name, args] of attempts) {
      const result = await raw(app, name, args);
      expect(result.isError, name).toBe(true);
      expect(result.content[0]!.text, name).toContain(
        "refused: this write is not under a task",
      );
    }
    expect(repo.commits).toHaveLength(0);
  });

  it("accepts a write under an open task, and records the task on the commit and the journal event", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N002", step: "break down" });
    const added = await raw(app, "node_add", {
      parentId: "P1-N002",
      title: "A first piece",
      outcome: "The first piece exists.",
      task: "T001",
      session: "session one",
    });
    expect(added.isError).toBeUndefined();
    expect(repo.commits.at(-1)!.message).toBe("P1-N002: node added (T001)");
    const events = repo.files
      .get(repo.heads.get("main")!)!
      .get(journalPathFor(NOW))!
      .trim()
      .split("\n")
      .map(
        (l) =>
          JSON.parse(l) as {
            event: string;
            task: string | null;
            note?: string;
          },
      );
    // The new node ("A first piece") offers `plan` the moment it is
    // added, so a `step-offered` line rides beside this commit's own
    // `state-written` line (P5-N101, child 4); that one carries no
    // task, so this reads the write's own line, not just the last one.
    const written = events.filter((e) => e.event === "state-written");
    expect(written.at(-1)!.task).toBe("T001");
    expect(written.at(-1)!.note).not.toContain("no task");
  });

  it("refuses a task that is closed or unknown, and one closed since the write began", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    await call(app, "task_open", { nodeId: "P1-N002", step: "execute" });
    await call(app, "task_close", {
      taskId: "T001",
      status: "blocked",
      summary: "Stuck.",
    });
    const closed = await raw(app, "node_update", {
      nodeId: "P1-N002",
      reason: "x",
      note: "n",
      task: "T001",
    });
    expect(closed.isError).toBe(true);
    expect(closed.content[0]!.text).toContain(
      "task T001 is blocked, not open; a write needs an open task",
    );
    const unknown = await raw(app, "decision_open", {
      nodeId: null,
      question: "Why?",
      default: "b",
      task: "T999",
    });
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0]!.text).toBe("no task T999");
  });

  it("accepts a change the owner dictated, and says so on the commit and in the journal", async () => {
    const repo = repoWith(plan());
    const held = await raw(appOver(repo), "node_update", {
      nodeId: "P1-N003",
      reason: "held until the next milestone",
      hold: { kind: "blocked", reason: "until the next milestone" },
      ownerInstruction: "Hold P1-N003 until the next milestone",
    });
    expect(held.isError).toBeUndefined();
    expect(repo.commits[0]!.message).toBe(
      "P1-N003: held until the next milestone (no task: the owner's instruction)",
    );
    expect(
      repo.files.get(repo.heads.get("main")!)!.get(journalPathFor(NOW)),
    ).toContain(
      '[no task; the owner\'s instruction: \\"Hold P1-N003 until the next milestone\\"]',
    );
  });

  it("leaves the loop's own tools and the view's actions as they were", async () => {
    const state = plan();
    state.nodes[1]!.hold = { kind: "gated", reason: "owner review" };
    const repo = repoWith(state);
    const app = appOver(repo);
    const lifted = await app.request(
      `/view/${OWNER}/${REPO}/node/P1-N002/action`,
      {
        method: "POST",
        headers: {
          Cookie: validCookie(),
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: "action=lift-hold",
      },
    );
    expect(lifted.status).toBe(200);
    const opened = await raw(app, "task_open", {
      nodeId: "P1-N002",
      step: "execute",
      taken: "assistant",
    });
    expect(opened.isError).toBeUndefined();
    const cost = await raw(app, "task_cost", {
      taskId: "T001",
      tokensIn: 1,
      tokensOut: 1,
      source: "transcript",
    });
    expect(cost.isError).toBeUndefined();
  });
});

describe("acceptance and holds", () => {
  it("lifts a node's hold when the node is accepted as done", async () => {
    const state = plan();
    state.nodes[1]!.stage = "executing";
    state.nodes[1]!.hold = { kind: "gated", reason: "the owner accepts it" };
    const repo = repoWith(state);
    const done = await call(appOver(repo), "node_update", {
      nodeId: "P1-N002",
      reason: "accepted",
      stage: "done",
    });
    expect(done.structuredContent!.changes).toEqual([
      "stage executing -> done",
      "hold lifted",
      "P1-N002 done 2026-10-30",
    ]);
    const s = stateAtHead(repo);
    expect(s.nodes.find((n) => n.id === "P1-N002")!.hold).toBeNull();
    expect(checkState(s).findings).toEqual([]);
  });
});
