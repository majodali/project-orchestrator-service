import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import type { PullRequestDetails } from "../src/planRegister/pullRequestDetails.js";
import {
  decision,
  node,
  sampleState,
  stateJson,
  task,
} from "./support/states.js";
import {
  FakePullRequestDetails,
  FakeRepository,
  NOW,
  OWNER,
  REPO,
  SHA_A,
  attributeText,
  textOf,
  validCookie,
  viewEnv,
} from "./support/view.js";

/**
 * The node panel beside the tree (node P5-N017; the specification of
 * P5-N003, "The node panel" and "The path", X1): `GET
 * /view/<owner>/<repo>/api/node/<id>` and the fragment it answers.
 */

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

function appOver(
  repo: FakeRepository,
  pullRequestDetails?: PullRequestDetails,
) {
  return createApp({
    view: { reader: repo, pullRequestDetails, now: () => NOW },
  });
}

function sampleRepo(): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(sampleState()));
  return repo;
}

async function get(app: ReturnType<typeof createApp>, path: string) {
  const res = await app.request(path, { headers: { Cookie: validCookie() } });
  return { res, html: await res.text() };
}

function panelPath(id: string, owner = OWNER, repo = REPO): string {
  return `/view/${owner}/${repo}/api/node/${id}`;
}

/** Every `data-<name>` element's text, in page order (as viewPages.test.ts). */
function all(html: string, attribute: string): string[] {
  const out: string[] = [];
  const re = new RegExp(
    `<(\\w+)[^>]*\\b${attribute}(?:="[^"]*")?(?=[\\s>])[^>]*>`,
    "g",
  );
  for (const m of html.matchAll(re)) {
    const tag = m[1]!;
    const start = m.index! + m[0].length;
    const end = html.indexOf(`</${tag}>`, start);
    out.push(textOf(html.slice(start, end)));
  }
  return out;
}

describe("the tree page's panel container", () => {
  it("carries a hidden panel, its fetch base under the path scheme, and a select hook on every title", async () => {
    const { html } = await get(appOver(sampleRepo()), `/view/${OWNER}/${REPO}`);
    expect(html).toContain(
      `<aside data-node-panel hidden data-panel-base="/view/${OWNER}/${REPO}/api/node/" data-changed-since-base="/view/${OWNER}/${REPO}/api/changed-since/">`,
    );
    expect(html).toContain(`data-select="P1-N001"`);
    // The split layout holds the tree and the panel beside each other.
    expect(html.indexOf('<div class="split">')).toBeLessThan(
      html.indexOf("data-plan"),
    );
    expect(html.indexOf("data-plan")).toBeLessThan(
      html.indexOf("<aside data-node-panel"),
    );
  });
});

describe("GET /view/<owner>/<repo>/api/node/<id>", () => {
  it("answers the panel: needs, criteria, tasks, dependencies, then the note, folded shut", async () => {
    const state = sampleState();
    state.nodes.find((n) => n.id === "P1-N003")!.note = "A short note.";
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { res, html } = await get(appOver(repo), panelPath("P1-N003"));
    expect(res.status).toBe(200);
    expect(html).toContain('data-node-panel-for="P1-N003"');
    const order = [
      "data-panel-needs",
      "data-panel-criteria",
      "data-panel-tasks",
      "data-panel-deps",
      "data-panel-note",
    ].map((marker) => html.indexOf(marker));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // The note is inside a closed <details>, not an opened one.
    const noteAt = html.indexOf("<details data-panel-note>");
    expect(html.slice(noteAt, noteAt + 40)).not.toContain("open");
  });

  it("surfaces what needs the owner and the criteria far closer to the top than the node page does", async () => {
    const repo = sampleRepo();
    const { html: panel } = await get(appOver(repo), panelPath("P1-N003"));
    const { html: nodePage } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N003`,
    );
    const panelFirstAction = panel.indexOf("data-hold");
    const pageFirstAction = nodePage.indexOf("data-hold");
    expect(panelFirstAction).toBeGreaterThanOrEqual(0);
    expect(panelFirstAction).toBeLessThan(pageFirstAction);
    const panelCriteria = panel.indexOf("data-panel-criteria");
    const pageCriteria = nodePage.indexOf('data-field="documents"');
    expect(panelCriteria).toBeLessThan(pageCriteria);
  });

  it("shows the criteria as a link to the linked document when there is one", async () => {
    const { html } = await get(appOver(sampleRepo()), panelPath("P1-N003"));
    expect(html).toContain('data-criteria-source="document"');
    expect(html).toContain("plan: docs/plans/third.md");
    expect(html).toContain(`/blob/${SHA_A}/docs/plans/third.md`);
  });

  it("falls back to the note, read as text and never ticked, when there is no document", async () => {
    const state = sampleState();
    const n = state.nodes.find((x) => x.id === "P1-N004")!;
    n.note = "1. First criterion\n2. Second criterion";
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), panelPath("P1-N004"));
    expect(html).toContain('data-criteria-source="note"');
    expect(html).toContain("First criterion");
    expect(html).not.toContain("checkbox");
  });

  it("carries the one met-or-not judgement from the check child's last verify task", async () => {
    // Met: the node and its check child both reached `done`.
    const met = sampleState();
    met.nodes.find((n) => n.id === "P1-N004")!.stage = "done";
    met.nodes.find((n) => n.id === "P1-N004")!.done = "2026-10-29";
    met.nodes.push(
      node({
        id: "P1-N009",
        kind: "check",
        title: "Verification of the part in flight",
        stage: "done",
        parent: "P1-N004",
        done: "2026-10-29",
      }),
    );
    met.tasks.push(
      task({
        id: "T010",
        node: "P1-N009",
        step: "verify",
        role: "reviewer",
        summary: "Every criterion was met.",
      }),
    );
    const metRepo = new FakeRepository();
    metRepo.heads.set("main", SHA_A);
    metRepo.setFile(SHA_A, "orchestration/state.json", stateJson(met));
    const { html: metHtml } = await get(appOver(metRepo), panelPath("P1-N004"));
    expect(metHtml).toContain('data-verify-judgement="met"');
    expect(metHtml).toContain("T010");

    // Unmet: the rework is offered again, so the node stays verifying
    // with its one check child not done (invariant 11).
    const blocked = sampleState();
    blocked.nodes.find((n) => n.id === "P1-N004")!.stage = "verifying";
    blocked.nodes.push(
      node({
        id: "P1-N009",
        kind: "check",
        title: "Verification of the part in flight",
        stage: "executing",
        parent: "P1-N004",
        hold: { kind: "blocked", reason: "verification failed" },
      }),
    );
    blocked.tasks.push(
      task({
        id: "T011",
        node: "P1-N009",
        step: "verify",
        role: "reviewer",
        status: "blocked",
        summary: "Criterion 3 was not met.",
        opened: "2026-10-30T09:00:00Z",
        closed: "2026-10-30T11:00:00Z",
      }),
    );
    const blockedRepo = new FakeRepository();
    blockedRepo.heads.set("main", SHA_A);
    blockedRepo.setFile(SHA_A, "orchestration/state.json", stateJson(blocked));
    const { html: blockedHtml } = await get(
      appOver(blockedRepo),
      panelPath("P1-N004"),
    );
    expect(blockedHtml).toContain('data-verify-judgement="unmet"');
    expect(blockedHtml).toContain("T011");
    expect(blockedHtml).toContain("Criterion 3 was not met.");
  });

  it("says a node is not yet verified when it carries no check child", async () => {
    const { html } = await get(appOver(sampleRepo()), panelPath("P1-N002"));
    expect(html).toContain('data-verify-judgement="none"');
  });

  it("shows only the open decisions, with their forms, as what needs the owner", async () => {
    const { html } = await get(appOver(sampleRepo()), panelPath("P1-N003"));
    expect(all(html, "data-decision")).toEqual([
      expect.stringContaining("D001 Which store holds the answers?"),
    ]);
    expect(html).toContain("decide");

    // P1-N002 carries only a closed, standing decision: nothing to ask.
    const { html: done } = await get(
      appOver(sampleRepo()),
      panelPath("P1-N002"),
    );
    expect(done).not.toContain("data-decision=");
  });

  it("offers the node's own lifecycle action where its start waits", async () => {
    const { html } = await get(appOver(sampleRepo()), panelPath("P1-N008"));
    expect(html).toContain("approve-start");
    expect(attributeText(html, "data-hold")).toBe(
      "start needs the owner's approval",
    );
  });

  it("says nothing needs the owner when nothing does", async () => {
    const { html } = await get(appOver(sampleRepo()), panelPath("P1-N004"));
    expect(html).toContain("data-empty");
    expect(html).toContain("Nothing needs you here.");
  });

  // P5-N057: the flat task list is now preparation (any non-execute
  // task on the node) plus the iterations (execute tasks paired with
  // their check child's verify task). P1-N002 carries one execute
  // task (T001, its only iteration) and one stray verify task (T003,
  // no check child here, so it lands in preparation).
  it("shows preparation tasks apart, with their model", async () => {
    const { html } = await get(appOver(sampleRepo()), panelPath("P1-N002"));
    expect(all(html, "data-task")).toEqual([expect.stringContaining("T003")]);
    expect(all(html, "data-task")[0]).toContain("recorded-model");
  });

  it("shows the latest iteration's own task and pull request link", async () => {
    const { html } = await get(appOver(sampleRepo()), panelPath("P1-N002"));
    expect(html).toContain('data-iteration-latest data-iteration-number="1"');
    expect(html).toContain(
      '<a href="/view/majodali/project-orchestrator/task/T001">T001</a>',
    );
    expect(html).toContain(
      "https://github.com/majodali/project-orchestrator-service/pull/18",
    );
  });

  it("names dependencies as links that select, not navigate", async () => {
    const { html } = await get(appOver(sampleRepo()), panelPath("P1-N002"));
    expect(html).toContain('data-field="needed-by"');
    expect(html).toContain('data-select="P1-N006"');
    expect(html).toContain("<button");
  });

  it("answers 404 for a node the state file lacks, and for the wrong project", async () => {
    const repo = sampleRepo();
    const { res, html } = await get(appOver(repo), panelPath("P9-N999"));
    expect(res.status).toBe(404);
    expect(html).toContain("data-error");
    expect(html).toContain("P9-N999");

    const { res: wrongProject } = await get(
      appOver(repo),
      panelPath("P1-N002", "someone-else", "other-repo"),
    );
    expect(wrongProject.status).toBe(404);
  });

  it("is refused without the view cookie with a bare 401, not the 303 a document request gets", async () => {
    const app = appOver(sampleRepo());
    const res = await app.request(panelPath("P1-N002"));
    expect(res.status).toBe(401);
    expect(res.headers.get("Location")).toBeNull();
    expect(await res.text()).toBe("");
  });

  it("accepts only GET", async () => {
    const app = appOver(sampleRepo());
    const res = await app.request(panelPath("P1-N002"), {
      method: "POST",
      headers: { Cookie: validCookie() },
    });
    expect(res.status).toBe(405);
  });
});

/**
 * Each pull request a node's closed tasks name, read the same way a
 * verify claim's answer reads them (P2-N087): open, merged or closed;
 * whether it can be merged and, when not, why in words; and its
 * checks (node P5-N036).
 */
describe("the node panel's pull request detail (P5-N036)", () => {
  const PASSING = "majodali/project-orchestrator-service#101";
  const FAILING = "majodali/project-orchestrator-service#102";
  const REQUIRED_NEVER_RAN = "majodali/project-orchestrator-service#103";
  const CONFLICT = "majodali/project-orchestrator-service#104";
  const UNREADABLE = "majodali/project-orchestrator-service#105";
  const NODE_ID = "P1-N010";

  function stateWithFivePullRequests() {
    const state = sampleState();
    state.nodes.push(
      node({
        id: NODE_ID,
        title: "A node under review with five pull requests",
        stage: "verifying",
      }),
    );
    state.tasks.push(
      task({ id: "T100", node: NODE_ID, pr: PASSING }),
      task({ id: "T101", node: NODE_ID, pr: FAILING }),
      task({ id: "T102", node: NODE_ID, pr: REQUIRED_NEVER_RAN }),
      task({ id: "T103", node: NODE_ID, pr: CONFLICT }),
      task({ id: "T104", node: NODE_ID, pr: UNREADABLE }),
    );
    return state;
  }

  function repoWithFivePullRequests(): FakeRepository {
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(
      SHA_A,
      "orchestration/state.json",
      stateJson(stateWithFivePullRequests()),
    );
    return repo;
  }

  function fiveDetails(): FakePullRequestDetails {
    const details = new FakePullRequestDetails();
    details.set(PASSING, {
      mergeableState: "clean",
      checks: [{ name: "build", conclusion: "success" }],
    });
    details.set(FAILING, {
      mergeableState: "unstable",
      checks: [{ name: "lint", conclusion: "failure" }],
    });
    details.set(REQUIRED_NEVER_RAN, {
      mergeableState: "blocked",
      checks: [],
    });
    details.set(CONFLICT, {
      mergeableState: "dirty",
      checks: [{ name: "build", conclusion: "success" }],
    });
    details.fail(UNREADABLE, "could not read it: HTTP 404");
    return details;
  }

  // P5-N057: the Tasks section now shows full pull-request detail only
  // for the latest iteration's own pull request (earlier iterations
  // fold to one line each, with no pull request of their own shown).
  // Each state below carries one node whose only task names the one
  // pull request under test, so it is that node's sole iteration —
  // the same five GitHub answers as above, read the same way.
  const PR_NODE_ID = "P1-N020";

  function statePrNode(pr: string) {
    const state = sampleState();
    state.nodes.push(
      node({
        id: PR_NODE_ID,
        title: "A node with one pull request",
        stage: "verifying",
      }),
    );
    state.tasks.push(task({ id: "T200", node: PR_NODE_ID, pr }));
    return state;
  }

  function repoWithPr(pr: string): FakeRepository {
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(statePrNode(pr)));
    return repo;
  }

  async function panelFor(pr: string, details: FakePullRequestDetails) {
    const { html } = await get(
      appOver(repoWithPr(pr), details),
      panelPath(PR_NODE_ID),
    );
    return html;
  }

  it("shows a pull request's status, mergeability and checks, naming one it cannot read", async () => {
    const details = fiveDetails();

    const passing = await panelFor(PASSING, details);
    expect(passing).toContain(
      `data-pull-request="${PASSING}" data-pr-status="open"`,
    );
    expect(passing).toContain('data-pr-mergeable="true"');
    expect(passing).toContain("build: success");

    const failing = await panelFor(FAILING, details);
    expect(failing).toContain(
      `data-pull-request="${FAILING}" data-pr-status="open"`,
    );
    expect(failing).toContain("lint: failure");
    expect(failing).toContain(
      "cannot be merged: its checks are failing or still running",
    );

    const requiredNeverRan = await panelFor(REQUIRED_NEVER_RAN, details);
    expect(requiredNeverRan).toContain(
      `data-pull-request="${REQUIRED_NEVER_RAN}" data-pr-status="open"`,
    );
    expect(requiredNeverRan).toContain(
      "cannot be merged: branch protection is not satisfied: a required check or review is missing",
    );

    const conflict = await panelFor(CONFLICT, details);
    expect(conflict).toContain(
      `data-pull-request="${CONFLICT}" data-pr-status="open"`,
    );
    expect(conflict).toContain(
      "cannot be merged: it conflicts with its base branch",
    );

    const unreadable = await panelFor(UNREADABLE, details);
    expect(unreadable).toContain(
      `data-pull-request="${UNREADABLE}" data-pr-unreadable`,
    );
    expect(unreadable).toContain(
      "could not be read: could not read it: HTTP 404",
    );
  });

  it("shows merged and closed-without-merging status too", async () => {
    const details = fiveDetails();
    details.set(PASSING, { merged: true, mergeableState: "clean" });
    details.set(FAILING, { open: false, merged: false });

    const merged = await panelFor(PASSING, details);
    expect(merged).toContain(
      `data-pull-request="${PASSING}" data-pr-status="merged"`,
    );
    // A merged pull request carries no mergeability line.
    const mergedAt = merged.indexOf(`data-pull-request="${PASSING}"`);
    const mergedLi = merged.slice(mergedAt, merged.indexOf("</li>", mergedAt));
    expect(mergedLi).not.toContain("data-pr-mergeable");

    const closed = await panelFor(FAILING, details);
    expect(closed).toContain(
      `data-pull-request="${FAILING}" data-pr-status="closed"`,
    );
    expect(closed).toContain("cannot be merged: it was closed without merging");
  });

  it("warns beside the accept-review action before it is pressed, when a pull request cannot be merged", async () => {
    const { html } = await get(
      appOver(repoWithFivePullRequests(), fiveDetails()),
      panelPath(NODE_ID),
    );
    const sentence = attributeText(html, "data-action-sentence");
    expect(sentence).toContain("cannot be merged yet");
    expect(sentence).toContain(CONFLICT);
    expect(sentence).toContain(UNREADABLE);
    expect(sentence).toContain("state could not be read");
    // The action itself is not removed: the owner may still press it.
    expect(html).toContain('data-node-action="accept-review"');
  });

  it("adds no GitHub read for a node that carries no pull request", async () => {
    const details = new FakePullRequestDetails();
    let called = false;
    details.describe = async (refs) => {
      called = true;
      return {
        readable: [],
        unreadable: refs.map((ref) => ({ ref, reason: "" })),
      };
    };
    const { html } = await get(
      appOver(sampleRepo(), details),
      panelPath("P1-N004"),
    );
    expect(called).toBe(false);
    expect(html).not.toContain("data-panel-pull-requests");
  });

  it("never breaks the panel when the pull request client itself fails", async () => {
    const details = new FakePullRequestDetails();
    details.describe = async () => {
      throw new Error("the GitHub App is not configured");
    };
    const { res, html } = await get(
      appOver(repoWithFivePullRequests(), details),
      panelPath(NODE_ID),
    );
    expect(res.status).toBe(200);
    expect(html).toContain(
      "could not be read: the GitHub App is not configured",
    );
    expect(html).toContain("data-node-panel-content");
  });
});

/**
 * A node's work shown as iterations, the latest first (P5-N057):
 * each execute task on a node paired with the verify task on its
 * check child that judged it, the latest open and earlier ones
 * folded; a planning task before the first execute is preparation,
 * apart from the iterations.
 */
describe("the node panel's iterations (P5-N057)", () => {
  const CHECK_ID = "P1-N031";

  it("shows a node's one iteration, open, with no fold", async () => {
    const state = sampleState();
    const nodeId = "P1-N030";
    state.nodes.push(
      node({
        id: nodeId,
        title: "A node with one iteration",
        stage: "done",
        done: "2026-10-30",
      }),
    );
    state.nodes.push(
      node({
        id: CHECK_ID,
        kind: "check",
        title: "Verification",
        stage: "done",
        parent: nodeId,
        outcome: null,
        done: "2026-10-30",
      }),
    );
    state.tasks.push(
      task({
        id: "T500",
        node: nodeId,
        pr: "majodali/project-orchestrator-service#200",
        summary: "Built the thing.",
      }),
      task({
        id: "T501",
        node: CHECK_ID,
        step: "verify",
        role: "reviewer",
        summary: "Every criterion was met.",
      }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), panelPath(nodeId));

    expect(html).toContain("data-iteration-latest");
    expect(html).toContain('data-iteration-number="1"');
    expect(html).toContain("Built the thing.");
    expect(html).toContain('data-iteration-verify="met"');
    expect(html).toContain("Every criterion was met.");
    expect(html).not.toContain("data-iterations-earlier");
  });

  it("shows a node's own decision raised at an iteration's task", async () => {
    const state = sampleState();
    const nodeId = "P1-N030";
    state.nodes.push(
      node({
        id: nodeId,
        title: "A node with one iteration",
        stage: "executing",
      }),
    );
    state.decisions.push(
      decision({
        id: "D900",
        node: nodeId,
        question: "A question this iteration raised?",
        default: "yes",
      }),
    );
    state.tasks.push(
      task({
        id: "T500",
        node: nodeId,
        status: "open",
        closed: null,
        ref: null,
      }),
    );
    const journalText = JSON.stringify({
      event: "state-written",
      task: "T500",
      session: "session_decider",
      note: "decision_open D900: A question this iteration raised?",
    });
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    repo.setFile(SHA_A, "orchestration/journal/2026-10.jsonl", journalText);
    const { html } = await get(appOver(repo), panelPath(nodeId));

    expect(html).toContain("data-iteration-decisions");
    expect(html).toContain('data-decision-ref="D900"');
    expect(html).toContain("A question this iteration raised?");
  });

  it("folds three iterations, the first (and another) failed, latest open", async () => {
    const state = sampleState();
    const nodeId = "P1-N030";
    state.nodes.push(
      node({ id: nodeId, title: "A node reworked twice", stage: "verifying" }),
    );
    state.nodes.push(
      node({
        id: CHECK_ID,
        kind: "check",
        title: "Verification",
        stage: "executing",
        parent: nodeId,
        outcome: null,
      }),
    );
    state.tasks.push(
      task({
        id: "T500",
        node: nodeId,
        summary: "First attempt.",
        opened: "2026-10-28T10:00:00Z",
        closed: "2026-10-28T11:00:00Z",
      }),
      task({
        id: "T501",
        node: CHECK_ID,
        step: "verify",
        role: "reviewer",
        status: "blocked",
        summary: "Criterion 1 was not met.",
        opened: "2026-10-28T11:00:00Z",
        closed: "2026-10-28T12:00:00Z",
      }),
      task({
        id: "T502",
        node: nodeId,
        summary: "Second attempt.",
        opened: "2026-10-29T10:00:00Z",
        closed: "2026-10-29T11:00:00Z",
      }),
      task({
        id: "T503",
        node: CHECK_ID,
        step: "verify",
        role: "reviewer",
        status: "blocked",
        summary: "Criterion 2 was not met.",
        opened: "2026-10-29T11:00:00Z",
        closed: "2026-10-29T12:00:00Z",
      }),
      task({
        id: "T504",
        node: nodeId,
        summary: "Third attempt, the one open.",
        status: "closed",
        opened: "2026-10-30T09:00:00Z",
        closed: "2026-10-30T10:00:00Z",
      }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), panelPath(nodeId));

    expect(html).toContain("Earlier iterations (2)");
    const foldedAt = html.indexOf("data-iterations-earlier");
    const folded = html.slice(foldedAt);
    expect(folded).toContain('data-iteration-number="1"');
    expect(folded).toContain('data-iteration-number="2"');
    expect(folded).toContain("not met");
    const latestAt = html.indexOf("data-iteration-latest");
    const latest = html.slice(latestAt, foldedAt);
    expect(latest).toContain('data-iteration-number="3"');
    expect(latest).toContain("Third attempt, the one open.");
    // The third attempt's own execute closed, but no verify task has
    // run on it yet: that half is the one still open.
    expect(latest).toContain('data-iteration-open="verify"');
  });

  it("pairs each round with the verify task that judged it, not by position (T633 rework)", async () => {
    const state = sampleState();
    const nodeId = "P1-N030";
    state.nodes.push(
      node({
        id: nodeId,
        title: "A node reworked once, re-asked along the way",
        stage: "done",
        done: "2026-10-30",
      }),
    );
    state.nodes.push(
      node({
        id: CHECK_ID,
        kind: "check",
        title: "Verification",
        stage: "done",
        parent: nodeId,
        outcome: null,
        done: "2026-10-30",
      }),
    );
    state.tasks.push(
      task({
        id: "T500",
        node: nodeId,
        summary: "First attempt.",
        opened: "2026-10-28T10:00:00Z",
        closed: "2026-10-28T11:00:00Z",
      }),
      // Re-asked of the owner before it could judge the round: no
      // judgement of its own, so it must not consume the round's
      // slot in the pairing.
      task({
        id: "T501",
        node: CHECK_ID,
        step: "verify",
        role: "reviewer",
        status: "needs-judgment",
        summary: "Needs the owner before criterion 1 can be judged.",
        opened: "2026-10-28T11:00:00Z",
        closed: "2026-10-28T12:00:00Z",
      }),
      // The re-offered verify that actually judged the first round,
      // once the owner answered.
      task({
        id: "T502",
        node: CHECK_ID,
        step: "verify",
        role: "reviewer",
        status: "blocked",
        summary: "Criterion 1 was not met.",
        opened: "2026-10-28T13:00:00Z",
        closed: "2026-10-28T14:00:00Z",
      }),
      task({
        id: "T503",
        node: nodeId,
        summary: "Second attempt, the rework.",
        opened: "2026-10-29T10:00:00Z",
        closed: "2026-10-29T11:00:00Z",
      }),
      task({
        id: "T504",
        node: CHECK_ID,
        step: "verify",
        role: "reviewer",
        summary: "Every criterion was met.",
        opened: "2026-10-29T11:00:00Z",
        closed: "2026-10-29T12:00:00Z",
      }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), panelPath(nodeId));

    // Pairing by position would give the first round T501 (still
    // needing the owner, no judgement) and the second round T502
    // ("not met", really the first round's own result), dropping
    // T503's "met" — the actual second-round judgement — entirely.
    expect(html).toContain("Earlier iterations (1)");
    const foldedAt = html.indexOf("data-iterations-earlier");
    const folded = html.slice(foldedAt);
    expect(folded).toContain('data-iteration-number="1"');
    expect(folded).toContain("not met");
    expect(folded).not.toContain("needs-judgment");
    const latestAt = html.indexOf("data-iteration-latest");
    const latest = html.slice(latestAt, foldedAt);
    expect(latest).toContain('data-iteration-number="2"');
    expect(latest).toContain('data-iteration-verify="met"');
    expect(latest).toContain("Every criterion was met.");
  });

  it("says which half is open and for how long, for an iteration in progress", async () => {
    const state = sampleState();
    const nodeId = "P1-N030";
    state.nodes.push(
      node({ id: nodeId, title: "A node mid-execution", stage: "executing" }),
    );
    state.tasks.push(
      task({
        id: "T500",
        node: nodeId,
        status: "open",
        closed: null,
        ref: null,
        summary: "Working on it.",
        opened: "2026-10-30T10:00:00Z",
      }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), panelPath(nodeId));

    expect(html).toContain('data-iteration-open="execute"');
    expect(html).toContain("execute open, for 2 hours.");
  });

  it("shows only preparation for a node with just a planning task", async () => {
    const state = sampleState();
    const nodeId = "P1-N030";
    state.nodes.push(
      node({
        id: nodeId,
        title: "A node only planned so far",
        stage: "planned",
      }),
    );
    state.tasks.push(
      task({
        id: "T500",
        node: nodeId,
        step: "plan",
        role: "planner",
        summary: "Wrote the plan.",
      }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), panelPath(nodeId));

    expect(html).toContain("data-panel-preparation");
    expect(html).toContain('<tr data-task="T500">');
    expect(html).not.toContain("data-panel-iterations");
    const tasksAt = html.indexOf("data-panel-tasks");
    const tasksSection = html.slice(
      tasksAt,
      html.indexOf("</section>", tasksAt),
    );
    expect(tasksSection).not.toContain("data-empty");
  });
});

describe("a project decision with no node", () => {
  it("does not appear on any node's panel", async () => {
    const state = sampleState();
    state.decisions.push(
      decision({ id: "D900", node: null, question: "No node at all?" }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), panelPath("P1-N001"));
    expect(html).not.toContain("D900");
  });
});
