import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { journalPathFor } from "../src/model/store.js";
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
  expectGithubLinksOpenInNewTab,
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
  it("carries the owner's queue, the panel's fetch base under the path scheme, and a select hook on every title", async () => {
    const { html } = await get(appOver(sampleRepo()), `/view/${OWNER}/${REPO}`);
    expect(html).toContain(
      `<aside data-node-panel data-panel-base="/view/${OWNER}/${REPO}/api/node/" data-changed-since-base="/view/${OWNER}/${REPO}/api/changed-since/">`,
    );
    expect(html).toContain("data-owner-queue");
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

describe("the owner's queue in the empty panel (node P5-N068, C6)", () => {
  it("lists every open decision, every start waiting on approval and every held node, each a link that selects its node", async () => {
    const { html } = await get(appOver(sampleRepo()), `/view/${OWNER}/${REPO}`);
    const queueAt = html.indexOf("data-owner-queue");
    const queue = html.slice(queueAt, html.indexOf("</aside>", queueAt));
    // D001 is the only open decision on a node (D002 names none, RU-001
    // is already closed): the panel's own section counts it, naming
    // its node, P1-N003.
    expect(queue).toContain('data-queue-count="decisions">1<');
    expect(queue.slice(queue.indexOf('data-queue-list="decisions"'))).toContain(
      'data-select="P1-N003"',
    );
    // P1-N008 is the only node ready but waiting on the owner's
    // go-ahead (`start: "approve"`, no hold of its own).
    expect(queue).toContain('data-queue-count="approval">1<');
    expect(queue.slice(queue.indexOf('data-queue-list="approval"'))).toContain(
      'data-select="P1-N008"',
    );
    // P1-N003 (held gated) and P1-N007 (held blocked) are the two
    // held nodes; P2-N001 is parked, not held, and stays out.
    expect(queue).toContain('data-queue-count="held">2<');
    const held = queue.slice(queue.indexOf('data-queue-list="held"'));
    expect(held).toContain('data-select="P1-N003"');
    expect(held).toContain('data-select="P1-N007"');
    expect(held).not.toContain('data-select="P2-N001"');
  });

  it("counts held and waiting-on-approval over work nodes only, like the status chips (a check node counts in no total)", async () => {
    const state = sampleState();
    state.nodes.push(
      node({
        id: "P1-N009",
        title: "A check node also held, for this test alone",
        kind: "check",
        stage: "specified",
        parent: "P1-N001",
        hold: { kind: "gated", reason: "a question raised at verification" },
      }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), `/view/${OWNER}/${REPO}`);
    const queueAt = html.indexOf("data-owner-queue");
    const queue = html.slice(queueAt, html.indexOf("</aside>", queueAt));
    expect(queue).toContain('data-queue-count="held">2<');
    expect(queue).not.toContain('data-select="P1-N009"');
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
    // Sections 3 to 6 (here: tasks, deps, note) are closed <details>,
    // never opened; needs and criteria stay plain sections (P5-N069).
    for (const marker of ["data-panel-tasks", "data-panel-deps"]) {
      const at = html.indexOf(`<details ${marker}>`);
      expect(at).toBeGreaterThanOrEqual(0);
      expect(html.slice(at, at + 40)).not.toContain("open");
    }
    expect(html).toContain("<section data-panel-needs>");
    expect(html).toContain("<section data-panel-criteria>");
    const noteAt = html.indexOf("<details data-panel-note>");
    expect(html.slice(noteAt, noteAt + 40)).not.toContain("open");
  });

  it("shows the showcase section, folded shut, between criteria and tasks when the latest task carries one (P5-N069)", async () => {
    const state = sampleState();
    state.tasks.push(
      task({
        id: "T900",
        node: "P1-N001",
        pr: "majodali/project-orchestrator-service#99",
        showcase: [{ title: "Layout", path: "docs/plans/p5-n050/layout.png" }],
      }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), panelPath("P1-N001"));
    const criteriaAt = html.indexOf("data-panel-criteria");
    const showcaseAt = html.indexOf("<details data-panel-showcase>");
    const tasksAt = html.indexOf("<details data-panel-tasks>");
    expect(criteriaAt).toBeGreaterThanOrEqual(0);
    expect(showcaseAt).toBeGreaterThan(criteriaAt);
    expect(tasksAt).toBeGreaterThan(showcaseAt);
    expect(html.slice(showcaseAt, showcaseAt + 40)).not.toContain("open");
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

  it("carries the reason in the markup when no list is answered", async () => {
    const { html } = await get(appOver(sampleRepo()), panelPath("P1-N003"));
    expect(html).toContain('data-criteria-reason="no-criteria-line"');
  });

  it("shows an answered list as a table, with data-criteria-table and each row's data-criterion", async () => {
    const state = sampleState();
    const n = state.nodes.find((x) => x.id === "P1-N004")!;
    n.note = "Criteria.\n1. First criterion.\n2. Second criterion.";
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), panelPath("P1-N004"));
    expect(html).toContain('data-criteria-source="note"');
    expect(html).not.toContain("data-criteria-reason");
    expect(html).toContain(
      '<div class="table-wrap"><table class="criteria" data-criteria-table>',
    );
    expect(html).toContain('<tr data-criterion="1">');
    expect(html).toContain('<tr data-criterion="2">');
    expect(html).toContain("First criterion.");
    expect(html).toContain("Second criterion.");
    // Section 2 no longer repeats the note as free text once a list is
    // answered, but the folded note section still shows it whole.
    expect(html).not.toContain(
      "From the note, read as free text and never ticked",
    );
    expect(html.indexOf("<details data-panel-note>")).toBeGreaterThan(
      html.indexOf("data-criteria-table"),
    );
  });

  it("shows the table, then the document's link line after it, when a list is answered and the node also names a document (P4-N059, P2-N218)", async () => {
    const state = sampleState();
    const n = state.nodes.find((x) => x.id === "P1-N003")!;
    n.note = "Criteria.\n1. First criterion.\n2. Second criterion.";
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), panelPath("P1-N003"));
    expect(html).toContain('data-criteria-source="note"');
    const tableAt = html.indexOf("data-criteria-table");
    const docAt = html.indexOf("plan: docs/plans/third.md");
    expect(tableAt).toBeGreaterThanOrEqual(0);
    expect(docAt).toBeGreaterThan(tableAt);
  });

  it('shows the criteria field as a table, data-criteria-source="field", above the note\'s own branches (node P5-N126, child A)', async () => {
    const state = sampleState();
    const n = state.nodes.find((x) => x.id === "P1-N004")!;
    n.note = "Criteria.\n1. From the note, never read now.";
    n.criteria = [
      { id: "1", text: "First, from the field." },
      { id: "2", text: "Second, from the field." },
    ];
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), panelPath("P1-N004"));
    expect(html).toContain('data-criteria-source="field"');
    expect(html).toContain(
      '<div class="table-wrap"><table class="criteria" data-criteria-table>',
    );
    expect(html).toContain('<tr data-criterion="1">');
    expect(html).toContain("First, from the field.");
    const criteriaAt = html.indexOf("<section data-panel-criteria>");
    const criteriaEnd = html.indexOf("</section>", criteriaAt);
    expect(html.slice(criteriaAt, criteriaEnd)).not.toContain(
      "From the note, never read now.",
    );
  });

  it("shows the field's table, then the document's link line after it, when the node also names one", async () => {
    const state = sampleState();
    const n = state.nodes.find((x) => x.id === "P1-N003")!;
    n.criteria = [{ id: "1", text: "From the field." }];
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), panelPath("P1-N003"));
    expect(html).toContain('data-criteria-source="field"');
    const tableAt = html.indexOf("data-criteria-table");
    const docAt = html.indexOf("plan: docs/plans/third.md");
    expect(tableAt).toBeGreaterThanOrEqual(0);
    expect(docAt).toBeGreaterThan(tableAt);
  });

  it("falls back to the note's own branches when the field is absent, today's assertions standing", async () => {
    const { html } = await get(appOver(sampleRepo()), panelPath("P1-N003"));
    expect(html).not.toContain('data-criteria-source="field"');
    expect(html).toContain('data-criteria-source="document"');
  });

  it("falls back to the note's own branches when the field is present but empty", async () => {
    const state = sampleState();
    const n = state.nodes.find((x) => x.id === "P1-N003")!;
    n.criteria = [];
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), panelPath("P1-N003"));
    expect(html).not.toContain('data-criteria-source="field"');
    expect(html).toContain('data-criteria-source="document"');
  });

  it("shows the status column from the check child's last verify task, by criterion id (node P5-N127, child B)", async () => {
    const state = sampleState();
    const n = state.nodes.find((x) => x.id === "P1-N004")!;
    n.criteria = [
      { id: "1", text: "First, met." },
      { id: "2", text: "Second, not met." },
      { id: "3", text: "Third, never assessed." },
      { id: "4", text: "Fourth, no verdict given." },
    ];
    state.nodes.push(
      node({
        id: "P1-N009",
        kind: "check",
        title: "Verification of the part in flight",
        stage: "executing",
        parent: "P1-N004",
      }),
    );
    state.tasks.push(
      task({
        id: "T010",
        node: "P1-N009",
        step: "verify",
        role: "reviewer",
        status: "blocked",
        summary: "Criterion 2 was not met.",
        verdicts: [
          { id: "1", verdict: "met" },
          { id: "2", verdict: "not-met", text: "Fails on an empty input." },
          { id: "3", verdict: "not-assessed" },
        ],
      }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), panelPath("P1-N004"));
    expect(html).toContain(
      "<thead><tr><th>#</th><th>Criterion</th><th>Status</th></tr></thead>",
    );
    const row1 = html.slice(
      html.indexOf('<tr data-criterion="1"'),
      html.indexOf('<tr data-criterion="2"'),
    );
    expect(row1).toContain('data-criterion-verdict="met"');
    expect(row1).toContain(">met (");
    expect(row1).toContain("T010");
    const row2 = html.slice(
      html.indexOf('<tr data-criterion="2"'),
      html.indexOf('<tr data-criterion="3"'),
    );
    expect(row2).toContain('data-criterion-verdict="not-met"');
    expect(row2).toContain("not met");
    expect(row2).toContain("Fails on an empty input.");
    const row3 = html.slice(
      html.indexOf('<tr data-criterion="3"'),
      html.indexOf('<tr data-criterion="4"'),
    );
    expect(row3).toContain('data-criterion-verdict="not-assessed"');
    expect(row3).toContain("not assessed");
    const row4 = html.slice(html.indexOf('<tr data-criterion="4"'));
    expect(row4.slice(0, row4.indexOf("</tr>"))).not.toContain(
      "data-criterion-verdict",
    );
  });

  it("shows no verdict for a criterion the verified node no longer carries (node P5-N127, child B)", async () => {
    const state = sampleState();
    const n = state.nodes.find((x) => x.id === "P1-N004")!;
    n.criteria = [{ id: "1", text: "The only one left." }];
    state.nodes.push(
      node({
        id: "P1-N009",
        kind: "check",
        title: "Verification of the part in flight",
        stage: "executing",
        parent: "P1-N004",
      }),
    );
    state.tasks.push(
      task({
        id: "T010",
        node: "P1-N009",
        step: "verify",
        role: "reviewer",
        status: "blocked",
        summary: "Criterion 2 was not met.",
        verdicts: [
          { id: "1", verdict: "met" },
          { id: "2", verdict: "not-met" },
        ],
      }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), panelPath("P1-N004"));
    const row1 = html.slice(
      html.indexOf('<tr data-criterion="1"'),
      html.indexOf("</tbody>"),
    );
    expect(row1).toContain('data-criterion-verdict="met"');
  });

  it("shows a criterion's test result beside its verdict, with a result, with a verdict only, and with neither (docs/specs/p5-n128-test-result-on-a-criterion.md, criterion 9)", async () => {
    const state = sampleState();
    const n = state.nodes.find((x) => x.id === "P1-N004")!;
    n.criteria = [
      { id: "1", text: "First, a result and a verdict.", test: "alpha" },
      { id: "2", text: "Second, a verdict only." },
      { id: "3", text: "Third, neither." },
    ];
    state.nodes.push(
      node({
        id: "P1-N009",
        kind: "check",
        title: "Verification of the part in flight",
        stage: "executing",
        parent: "P1-N004",
      }),
    );
    state.tasks.push(
      task({
        id: "T010",
        node: "P1-N009",
        step: "verify",
        role: "reviewer",
        status: "closed",
        summary: "Every criterion was met.",
        verdicts: [
          { id: "1", verdict: "met" },
          { id: "2", verdict: "met" },
        ],
        testResults: [
          {
            id: "1",
            test: "alpha",
            result: "failed",
            ranAt: "2026-12-10T11:00:00Z",
            runUrl:
              "https://github.com/majodali/project-orchestrator-service/actions/runs/102",
          },
        ],
      }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), panelPath("P1-N004"));
    const row1 = html.slice(
      html.indexOf('<tr data-criterion="1"'),
      html.indexOf('<tr data-criterion="2"'),
    );
    expect(row1).toContain('data-criterion-test-result="failed"');
    expect(row1).toContain('data-criterion-verdict="met"');
    expect(row1).toContain("failed");
    expect(row1).toContain("2026-12-10T11:00:00Z");
    const row2 = html.slice(
      html.indexOf('<tr data-criterion="2"'),
      html.indexOf('<tr data-criterion="3"'),
    );
    expect(row2).toContain('data-criterion-verdict="met"');
    expect(row2).not.toContain("data-criterion-test-result");
    const row3 = html.slice(
      html.indexOf('<tr data-criterion="3"'),
      html.indexOf("</tbody>"),
    );
    expect(row3).not.toContain("data-criterion-verdict");
    expect(row3).not.toContain("data-criterion-test-result");
  });

  it("shows no result from a table read from a note, which carries no test (The column)", async () => {
    const state = sampleState();
    const n = state.nodes.find((x) => x.id === "P1-N004")!;
    n.criteria = undefined;
    n.note = "Criteria.\n1. First criterion.\n2. Second criterion.";
    state.nodes.push(
      node({
        id: "P1-N009",
        kind: "check",
        title: "Verification of the part in flight",
        stage: "executing",
        parent: "P1-N004",
      }),
    );
    state.tasks.push(
      task({
        id: "T010",
        node: "P1-N009",
        step: "verify",
        role: "reviewer",
        status: "closed",
        summary: "Every criterion was met.",
        testResults: [
          {
            id: "1",
            test: "alpha",
            result: "passed",
            ranAt: "2026-10-30T12:00:00Z",
            runUrl: "x",
          },
        ],
      }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), panelPath("P1-N004"));
    expect(html).toContain('data-criteria-source="note"');
    expect(html).not.toContain("data-criterion-test-result");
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
    expect(metHtml).toContain('data-verify-status="passed"');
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
    expect(blockedHtml).toContain('data-verify-status="failed"');
    expect(blockedHtml).toContain("T011");
    expect(blockedHtml).toContain("Criterion 3 was not met.");
  });

  it("says a node is not yet verified when it carries no check child", async () => {
    const { html } = await get(appOver(sampleRepo()), panelPath("P1-N002"));
    expect(html).toContain('data-verify-status="none"');
  });

  it("carries the check child's own id as the verification's anchor, for the search box to land on (node P5-N088, criterion 3)", async () => {
    const state = sampleState();
    state.nodes.push(
      node({
        id: "P1-N009",
        kind: "check",
        title: "Verification of the part in flight",
        stage: "done",
        parent: "P1-N004",
        done: "2026-10-29",
      }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), panelPath("P1-N004"));
    expect(html).toContain('data-verify-of="P1-N009"');
    // Nothing when there is no check child at all.
    const { html: noCheck } = await get(
      appOver(sampleRepo()),
      panelPath("P1-N002"),
    );
    expect(noCheck).not.toContain("data-verify-of");
  });

  it("shows only the open decisions, with their forms, as what needs the owner", async () => {
    const { html } = await get(appOver(sampleRepo()), panelPath("P1-N003"));
    expect(all(html, "data-decision")).toEqual([
      expect.stringContaining("D001 Which store holds the answers?"),
    ]);
    expect(html).toContain("decide");

    // P1-N002 carries only a closed, standing decision: nothing to
    // ask, so it carries no "Open decisions" list — but the search box
    // must still be able to find it by id or text and land on it here
    // (node P5-N088, criterion 1), so it still shows, folded under
    // "Closed decisions", with no form of its own.
    const { html: done } = await get(
      appOver(sampleRepo()),
      panelPath("P1-N002"),
    );
    expect(done).not.toContain("data-panel-decisions>");
    expect(done).toContain("<details data-panel-decisions-closed>");
    expect(done).toContain('data-decision="RU-001"');
    expect(done).not.toContain("decide");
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

describe("the attention form on a budgeted node (P6-N011, child A, criterion 4)", () => {
  function stateWithBudget(): ReturnType<typeof sampleState> {
    const state = sampleState();
    state.nodes.find((n) => n.id === "P1-N004")!.budget = {
      pullRequests: 5,
      until: null,
    };
    return state;
  }

  function repoWithBudget(journalText = ""): FakeRepository {
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(
      SHA_A,
      "orchestration/state.json",
      stateJson(stateWithBudget()),
    );
    repo.setFile(SHA_A, journalPathFor(NOW), journalText);
    return repo;
  }

  it("is absent before the run's first run-started line", async () => {
    const { html } = await get(appOver(repoWithBudget()), panelPath("P1-N004"));
    expect(html).not.toContain("data-attention-form");
  });

  it("is present once a run-started line stands for the node", async () => {
    const journal = JSON.stringify({
      ts: "2026-10-30T09:00:00Z",
      event: "run-started",
      node: "P1-N004",
      number: 1,
      budget: { pullRequests: 5, until: null },
    });
    const { html } = await get(
      appOver(repoWithBudget(journal)),
      panelPath("P1-N004"),
    );
    expect(html).toContain("data-attention-form");
  });

  it("stays present after the run ends, since the owner enters the figure when they write the report", async () => {
    const journal = [
      JSON.stringify({
        ts: "2026-10-30T09:00:00Z",
        event: "run-started",
        node: "P1-N004",
        number: 1,
        budget: { pullRequests: 5, until: null },
      }),
      JSON.stringify({
        ts: "2026-10-30T12:00:00Z",
        event: "run-ended",
        node: "P1-N004",
        number: 1,
        reason: "budget",
        figures: { pullRequests: 5, untilPassed: false },
      }),
    ].join("\n");
    const { html } = await get(
      appOver(repoWithBudget(journal)),
      panelPath("P1-N004"),
    );
    expect(html).toContain("data-attention-form");
  });

  it("is absent on a node with no budget, whatever the journal carries", async () => {
    const journal = JSON.stringify({
      ts: "2026-10-30T09:00:00Z",
      event: "run-started",
      node: "P1-N002",
      number: 1,
      budget: { pullRequests: 5, until: null },
    });
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(sampleState()));
    repo.setFile(SHA_A, journalPathFor(NOW), journal);
    const { html } = await get(appOver(repo), panelPath("P1-N002"));
    expect(html).not.toContain("data-attention-form");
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

  it("shows each pull request's status, mergeability and checks, naming one it cannot read, together in one panel", async () => {
    const { html } = await get(
      appOver(repoWithFivePullRequests(), fiveDetails()),
      panelPath(NODE_ID),
    );

    expect(html).toContain(
      `data-pull-request="${PASSING}" data-pr-status="open"`,
    );
    expect(html).toContain('data-pr-mergeable="true"');
    expect(html).toContain("build: success");

    expect(html).toContain(
      `data-pull-request="${FAILING}" data-pr-status="open"`,
    );
    expect(html).toContain("lint: failure");
    expect(html).toContain(
      "cannot be merged: its checks are failing or still running",
    );

    expect(html).toContain(
      `data-pull-request="${REQUIRED_NEVER_RAN}" data-pr-status="open"`,
    );
    expect(html).toContain(
      "cannot be merged: branch protection is not satisfied: a required check or review is missing",
    );

    expect(html).toContain(
      `data-pull-request="${CONFLICT}" data-pr-status="open"`,
    );
    expect(html).toContain(
      "cannot be merged: it conflicts with its base branch",
    );

    expect(html).toContain(
      `data-pull-request="${UNREADABLE}" data-pr-unreadable`,
    );
    expect(html).toContain("could not be read: could not read it: HTTP 404");
  });

  it("shows merged and closed-without-merging status too, beside the other four in the same panel", async () => {
    const details = fiveDetails();
    details.set(PASSING, { merged: true, mergeableState: "clean" });
    details.set(FAILING, { open: false, merged: false });
    const { html } = await get(
      appOver(repoWithFivePullRequests(), details),
      panelPath(NODE_ID),
    );

    expect(html).toContain(
      `data-pull-request="${PASSING}" data-pr-status="merged"`,
    );
    // A merged pull request carries no mergeability line.
    const mergedAt = html.indexOf(`data-pull-request="${PASSING}"`);
    const mergedLi = html.slice(mergedAt, html.indexOf("</li>", mergedAt));
    expect(mergedLi).not.toContain("data-pr-mergeable");

    expect(html).toContain(
      `data-pull-request="${FAILING}" data-pr-status="closed"`,
    );
    expect(html).toContain("cannot be merged: it was closed without merging");

    // The other three, untouched above, still read correctly beside them.
    expect(html).toContain(
      `data-pull-request="${REQUIRED_NEVER_RAN}" data-pr-status="open"`,
    );
    expect(html).toContain(
      `data-pull-request="${CONFLICT}" data-pr-status="open"`,
    );
    expect(html).toContain(
      `data-pull-request="${UNREADABLE}" data-pr-unreadable`,
    );
  });

  // P5-N057, criterion 2: the latest iteration itself shows its own
  // execute task's pull request with its check state, not only the
  // outcome-and-criteria section above. One node, one task, one pull
  // request, so that task's iteration is the node's latest (its only
  // one) and the assertion is unambiguous about which iteration shows it.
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

  it("shows the latest iteration's own pull request with its check state", async () => {
    const details = fiveDetails();
    const { html } = await get(
      appOver(repoWithPr(FAILING), details),
      panelPath(PR_NODE_ID),
    );
    const latestAt = html.indexOf("data-iteration-latest");
    const tasksEnd = html.indexOf("</details>", latestAt);
    const latestHtml = html.slice(latestAt, tasksEnd);
    expect(latestHtml).toContain("data-iteration-pull-request");
    expect(latestHtml).toContain(
      `data-pull-request="${FAILING}" data-pr-status="open"`,
    );
    expect(latestHtml).toContain("lint: failure");
    expect(latestHtml).toContain(
      "cannot be merged: its checks are failing or still running",
    );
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

  it("shows the pull-request check state inside the outcome-and-criteria section, open by default (P5-N069, criterion 2)", async () => {
    const { html } = await get(
      appOver(repoWithFivePullRequests(), fiveDetails()),
      panelPath(NODE_ID),
    );
    const criteriaAt = html.indexOf("<section data-panel-criteria>");
    const criteriaEnd = html.indexOf("</section>", criteriaAt);
    const criteriaHtml = html.slice(criteriaAt, criteriaEnd);
    expect(criteriaHtml).toContain("data-panel-pull-requests");
    expect(criteriaHtml).toContain(`data-pull-request="${PASSING}"`);
    expect(criteriaHtml).toContain("data-verify-status");
    // No longer duplicated inside the folded tasks section.
    const tasksAt = html.indexOf("<details data-panel-tasks>");
    const tasksEnd = html.indexOf("</details>", tasksAt);
    expect(html.slice(tasksAt, tasksEnd)).not.toContain(
      "data-panel-pull-requests",
    );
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

describe("an open decision's own summary and its context (P5-N051)", () => {
  function repoWithJournal(journalText: string): FakeRepository {
    const state = sampleState();
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    repo.setFile(SHA_A, journalPathFor(NOW), journalText);
    return repo;
  }

  it("shows the recorded summary, not the full question, beside the decision", async () => {
    const state = sampleState();
    state.decisions.find((d) => d.id === "D001")!.summary = "A short summary.";
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), panelPath("P1-N003"));
    expect(html).toContain("A short summary.");
    const row = html.slice(
      html.indexOf('data-decision="D001"'),
      html.indexOf("<details", html.indexOf('data-decision="D001"')),
    );
    expect(row).not.toContain("Which store holds the answers?");
  });

  it("falls back to the question's own first sentence when there is no summary", async () => {
    const { html } = await get(appOver(sampleRepo()), panelPath("P1-N003"));
    const row = html.slice(
      html.indexOf('data-decision="D001"'),
      html.indexOf("<details", html.indexOf('data-decision="D001"')),
    );
    expect(row).toContain("Which store holds the answers?");
  });

  it('carries the notice control beside the form that closes it, inside "View context" (P5-N112)', async () => {
    const { html } = await get(appOver(sampleRepo()), panelPath("P1-N003"));
    const detailsAt = html.indexOf(
      "<details",
      html.indexOf('data-decision="D001"'),
    );
    const detailsEnd = html.indexOf("</details>", detailsAt);
    const context = html.slice(detailsAt, detailsEnd);
    expect(context).toContain('data-decision-notice="D001"');
    expect(context).toContain(
      `action="/view/${OWNER}/${REPO}/decision/D001/notice"`,
    );
  });

  it("carries the full question, the options, the default, the rationale, the asking task's close summary and the node's pull requests only inside \"View context\"", async () => {
    const state = sampleState();
    const d = state.decisions.find((d) => d.id === "D001")!;
    d.options = ["git", "database"];
    d.rationale = "the owner wants it durable";
    const pr = "majodali/project-orchestrator-service#101";
    state.tasks.push(
      task({ id: "T200", node: "P1-N003", pr, summary: "Looked into it." }),
    );
    const journal = [
      JSON.stringify({
        ts: "2026-10-30T09:00:00Z",
        event: "state-written",
        task: "T200",
        node: "P1-N003",
        session: "session_abc",
        note: "decision_open D001: Which store holds the answers?",
      }),
    ].join("\n");
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    repo.setFile(SHA_A, journalPathFor(NOW), journal);

    const details = new FakePullRequestDetails();
    details.set(pr, {
      mergeableState: "clean",
      checks: [{ name: "build", conclusion: "success" }],
    });

    const { html } = await get(appOver(repo, details), panelPath("P1-N003"));
    const context = html.slice(
      html.indexOf("<details", html.indexOf('data-decision="D001"')),
    );
    expect(context).toContain("data-decision-question");
    expect(context).toContain("Which store holds the answers?");
    expect(context).toContain("data-decision-options");
    expect(context).toContain("git");
    expect(context).toContain("database");
    expect(context).toContain("Default: ");
    expect(context).toContain("the owner wants it durable");
    expect(context).toContain("data-decision-task");
    expect(context).toContain("T200");
    expect(context).toContain("Looked into it.");
    expect(context).toContain(`data-pull-request="${pr}"`);
    expect(context).toContain("build: success");
    // The answer form is inside the context, never beside the summary
    // alone (criterion 2): it is not found before "View context".
    const beforeContext = html.slice(
      html.indexOf('data-decision="D001"'),
      html.indexOf("<details", html.indexOf('data-decision="D001"')),
    );
    expect(beforeContext).not.toContain("data-decision-form");
    expect(context).toContain('data-decision-form="D001"');
  });

  it("carries the rerun-failed-run button beside a merge-watch-failed decision's summary, not only inside its context (node P2-N234)", async () => {
    const state = sampleState();
    state.decisions.push(
      decision({
        id: "D100",
        node: "P1-N003",
        question: "Post-merge check failed: …",
        default: "rerun the failed run",
      }),
    );
    const journal = [
      JSON.stringify({
        event: "merge-watch",
        ts: "2026-10-29T10:00:00Z",
        repository: "majodali/project-orchestrator-service",
        sha: "1".repeat(40),
        pr: "majodali/project-orchestrator-service#9",
        node: "P1-N003",
        task: null,
        session: null,
      }),
      JSON.stringify({
        event: "merge-watch-failed",
        ts: "2026-10-29T10:05:00Z",
        repository: "majodali/project-orchestrator-service",
        sha: "1".repeat(40),
        decision: "D100",
        failing: [
          {
            name: "CI",
            detailsUrl:
              "https://github.com/majodali/project-orchestrator-service/actions/runs/77",
          },
        ],
      }),
    ].join("\n");
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    repo.setFile(SHA_A, journalPathFor(NOW), journal);

    const { html } = await get(appOver(repo), panelPath("P1-N003"));
    const beforeContext = html.slice(
      html.indexOf('data-decision="D100"'),
      html.indexOf("<details", html.indexOf('data-decision="D100"')),
    );
    expect(beforeContext).toContain('data-operation="rerun-failed-run"');
    expect(beforeContext).toContain('data-run="77"');
    expect(beforeContext).toContain(
      '<input type="hidden" name="repository" value="majodali/project-orchestrator-service">',
    );
  });

  it("says no task is recorded when the journal carries none for the decision", async () => {
    const { html } = await get(
      appOver(repoWithJournal("")),
      panelPath("P1-N003"),
    );
    expect(html).toContain("No task recorded for this decision.");
  });

  it('offers "Discuss with the assistant" beside the summary, for an open decision', async () => {
    const { html } = await get(appOver(sampleRepo()), panelPath("P1-N003"));
    expect(html).toContain('data-decision-discuss="D001"');
    expect(html).toContain(
      `action="/view/${OWNER}/${REPO}/decision/D001/discuss"`,
    );
    expect(html).toContain("Discuss with the assistant");
  });

  it("adds no journal read for a node with no open decision", async () => {
    const repo = sampleRepo();
    const { html } = await get(appOver(repo), panelPath("P1-N002"));
    expect(html).not.toContain("data-decision-discuss");
    expect(
      repo.readCalls.some((c) => c.path.startsWith("orchestration/journal/")),
    ).toBe(false);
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
      html.indexOf("</details>", tasksAt),
    );
    expect(tasksSection).not.toContain("data-empty");
  });

  it("links a task's session when it names a Claude session, on a preparation row, the latest iteration's execute and verify tasks, and a folded iteration (node P5-N089, criterion 2)", async () => {
    const state = sampleState();
    const nodeId = "P1-N030";
    state.nodes.push(
      node({
        id: nodeId,
        title: "A node with a plan and a rework",
        stage: "verifying",
      }),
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
        step: "plan",
        role: "planner",
        summary: "Wrote the plan.",
        session: "session_plan",
      }),
      task({
        id: "T501",
        node: nodeId,
        summary: "First attempt.",
        session: "session_executeone",
        opened: "2026-10-28T10:00:00Z",
        closed: "2026-10-28T11:00:00Z",
      }),
      task({
        id: "T502",
        node: CHECK_ID,
        step: "verify",
        role: "reviewer",
        status: "blocked",
        summary: "Criterion 1 was not met.",
        session: "session_verifyone",
        opened: "2026-10-28T11:00:00Z",
        closed: "2026-10-28T12:00:00Z",
      }),
      task({
        id: "T503",
        node: nodeId,
        summary: "Second attempt, the one open.",
        session: "session_executetwo",
        opened: "2026-10-29T10:00:00Z",
        closed: null,
        status: "open",
        ref: null,
      }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), panelPath(nodeId));

    // Preparation row (T500).
    expect(html).toContain('href="https://claude.ai/code/session_plan"');
    // The latest iteration's own execute task (T503).
    expect(html).toContain('href="https://claude.ai/code/session_executetwo"');
    // The folded, earlier iteration's execute task (T501).
    expect(html).toContain('href="https://claude.ai/code/session_executeone"');
    // Its verify task (T502), inside that folded iteration's own line.
    const earlierAt = html.indexOf("data-iterations-earlier");
    expect(earlierAt).toBeGreaterThanOrEqual(0);
  });

  it("links the verify task's own session beside its judgement, not the execute task's (node P5-N089, criterion 2)", async () => {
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
        session: "session_reviewer",
      }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(met));
    const { html } = await get(appOver(repo), panelPath("P1-N004"));
    expect(html).toContain('data-verify-status="passed"');
    expect(html).toContain('href="https://claude.ai/code/session_reviewer"');
  });

  it("opens every github.com link in the panel in a new tab, with rel noopener (node P5-N089, criterion 1)", async () => {
    const state = sampleState();
    state.tasks.push(
      task({
        id: "T600",
        node: "P1-N003",
        pr: "majodali/project-orchestrator-service#204",
      }),
    );
    const details = new FakePullRequestDetails();
    details.set("majodali/project-orchestrator-service#204", {
      mergeableState: "clean",
      checks: [{ name: "build", conclusion: "success" }],
    });
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo, details), panelPath("P1-N003"));
    expect(html).toContain("https://github.com/");
    expectGithubLinksOpenInNewTab(html);
  });
});

describe("the quiet-task badge (P2-N211, criterion 3)", () => {
  function stateWithOpenTask(): ReturnType<typeof sampleState> {
    const state = sampleState();
    state.tasks.push(
      task({
        id: "T900",
        node: "P1-N004",
        step: "execute",
        status: "open",
        session: "session_abc",
        opened: "2026-10-30T11:00:00Z", // 60 minutes before NOW
        closed: null,
      }),
    );
    return state;
  }

  function repoWithTaskAndJournal(journalText: string): FakeRepository {
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(
      SHA_A,
      "orchestration/state.json",
      stateJson(stateWithOpenTask()),
    );
    repo.setFile(SHA_A, journalPathFor(NOW), journalText);
    return repo;
  }

  function quietRaisedLine(minutesQuiet = 60): string {
    return JSON.stringify({
      ts: "2026-10-30T11:30:00Z",
      event: "task-quiet-raised",
      task: "T900",
      node: "P1-N004",
      step: "execute",
      session: "session_abc",
      minutesQuiet,
    });
  }

  it("shows the badge with the minutes quiet and the session once the triager has raised it", async () => {
    const repo = repoWithTaskAndJournal(quietRaisedLine(60));
    const { html } = await get(appOver(repo), panelPath("P1-N004"));
    expect(html).toContain(">T900<");
    expect(html).toContain('data-quiet="60"');
    expect(html).toContain("data-quiet-badge");
    expect(html).toContain("quiet 60m");
    expect(html).toContain("session_abc");
  });

  it("shows no badge when the triager has never raised the task", async () => {
    const repo = repoWithTaskAndJournal("");
    const { html } = await get(appOver(repo), panelPath("P1-N004"));
    expect(html).toContain(">T900<");
    expect(html).not.toContain("data-quiet-badge");
  });

  it("shows no badge once the task has written again since the raise", async () => {
    const journal = [
      quietRaisedLine(60),
      JSON.stringify({
        ts: "2026-10-30T11:45:00Z",
        event: "state-written",
        task: "T900",
        node: "P1-N004",
        session: "session_abc",
        note: "node_update P1-N004",
      }),
    ].join("\n");
    const repo = repoWithTaskAndJournal(journal);
    const { html } = await get(appOver(repo), panelPath("P1-N004"));
    expect(html).not.toContain("data-quiet-badge");
  });

  it("shows no badge once the task has closed", async () => {
    const state = stateWithOpenTask();
    state.tasks.find((t) => t.id === "T900")!.status = "closed";
    state.tasks.find((t) => t.id === "T900")!.closed = NOW.toISOString();
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    repo.setFile(SHA_A, journalPathFor(NOW), quietRaisedLine(60));
    const { html } = await get(appOver(repo), panelPath("P1-N004"));
    expect(html).not.toContain("data-quiet-badge");
  });

  it("adds a journal read for a node with an open task, even with no open decision", async () => {
    const repo = repoWithTaskAndJournal(quietRaisedLine(60));
    await get(appOver(repo), panelPath("P1-N004"));
    expect(
      repo.readCalls.some((c) => c.path.startsWith("orchestration/journal/")),
    ).toBe(true);
  });
});

describe("an open task's deadline row (P2-N272, criterion 1)", () => {
  const TASK_LIVENESS_SETTINGS = {
    taskLiveness: {
      enabled: true,
      defaultEstimateMinutes: 30,
      estimateFactor: 2,
      minQuietMinutes: 20,
      etaGraceMinutes: 10,
      minReportMinutes: 5,
    },
  };

  function stateWithOpenTask(
    partial: Partial<ReturnType<typeof task>> = {},
  ): ReturnType<typeof sampleState> {
    const state = sampleState();
    state.tasks.push(
      task({
        id: "T900",
        node: "P1-N004",
        step: "execute",
        status: "open",
        session: "session_abc",
        opened: "2026-10-30T11:00:00Z",
        closed: null,
        ...partial,
      }),
    );
    return state;
  }

  it("shows the last activity, the progress note, the ETA and the deadline, beside the quiet badge (criteria 1 and 3)", async () => {
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(
      SHA_A,
      "orchestration/state.json",
      stateJson(
        stateWithOpenTask({
          lastUpdate: {
            at: "2026-10-30T11:50:00Z",
            note: "Making progress.",
            etaAt: "2026-10-30T13:00:00Z",
          },
        }),
      ),
    );
    repo.setFile(
      SHA_A,
      "orchestration/orchestrator.json",
      JSON.stringify(TASK_LIVENESS_SETTINGS),
    );
    repo.setFile(
      SHA_A,
      journalPathFor(NOW),
      JSON.stringify({
        ts: "2026-10-30T11:30:00Z",
        event: "task-quiet-raised",
        task: "T900",
        node: "P1-N004",
        step: "execute",
        session: "session_abc",
        minutesQuiet: 60,
      }),
    );
    const { html } = await get(appOver(repo), panelPath("P1-N004"));
    expect(html).toContain("data-quiet-badge");
    expect(html).toContain("data-task-deadline");
    expect(html).toContain('data-deadline-from="eta"');
    expect(html).toContain('data-deadline-at="2026-10-30T13:10:00Z"');
    expect(html).toContain("Last activity 10 minutes ago.");
    expect(html).toContain("Making progress.");
    expect(html).toContain("ETA 2026-10-30T13:00:00Z.");
    expect(html).toContain("Deadline 2026-10-30T13:10:00Z (eta).");
  });

  it("shows the deadline without an empty marker for a task with no lastUpdate (criterion 4)", async () => {
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(
      SHA_A,
      "orchestration/state.json",
      stateJson(stateWithOpenTask()),
    );
    const { html } = await get(appOver(repo), panelPath("P1-N004"));
    expect(html).toContain("data-task-deadline");
    expect(html).toContain('data-deadline-from="cap"');
    expect(html).toContain("Deadline 2026-10-31T11:00:00Z (cap).");
    expect(html).not.toContain("ETA");
    expect(html).not.toContain("undefined");
  });

  it("shows no deadline row, and does not break the page, for an open task with no clock (criterion 4)", async () => {
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(
      SHA_A,
      "orchestration/state.json",
      stateJson(
        stateWithOpenTask({ step: "specify", role: "planner", opened: null }),
      ),
    );
    const { res, html } = await get(appOver(repo), panelPath("P1-N004"));
    expect(res.status).toBe(200);
    expect(html).toContain('data-task="T900"');
    expect(html).not.toContain('data-task-deadline-for="T900"');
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

describe("a decision's context lists the showcase of the task that asked it (P5-N056, criterion 5)", () => {
  function stateWithAskedDecision(): ReturnType<typeof sampleState> {
    const state = sampleState();
    state.tasks.push(
      task({
        id: "T900",
        node: "P1-N001",
        pr: "majodali/project-orchestrator-service#99",
        showcase: [{ title: "Layout", path: "docs/plans/p5-n050/layout.png" }],
      }),
    );
    state.decisions.push(
      decision({
        id: "D900",
        node: "P1-N001",
        question: "Which way?",
        default: "left",
        rationale: "Asked by T900 at close.",
      }),
    );
    return state;
  }

  it("lists the asking task's showcase beside the open decision", async () => {
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(
      SHA_A,
      "orchestration/state.json",
      stateJson(stateWithAskedDecision()),
    );
    const { html } = await get(appOver(repo), panelPath("P1-N001"));
    const decisionAt = html.indexOf('data-decision="D900"');
    expect(decisionAt).toBeGreaterThanOrEqual(0);
    // The context (and so the showcase) sits inside "View context"
    // (P5-N051, criterion 2), itself inside the decision's own <li>;
    // a pull request's own <li> (P5-N036) can close before that, so
    // the boundary is the </details> that ends the context, not the
    // first </li> after it.
    const decisionLi = html.slice(
      decisionAt,
      html.indexOf("</li>", html.indexOf("</details>", decisionAt)),
    );
    expect(decisionLi).toContain("Showcase, from T900:");
    expect(decisionLi).toContain(
      'data-showcase-entry="docs/plans/p5-n050/layout.png"',
    );
    expect(decisionLi).toContain(">Layout<");
  });

  it("shows nothing extra for a decision whose rationale names no task", async () => {
    const state = sampleState();
    state.decisions.push(
      decision({
        id: "D901",
        node: "P1-N001",
        question: "A decision opened some other way?",
        default: "x",
        rationale: "the owner asked",
      }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), panelPath("P1-N001"));
    const decisionAt = html.indexOf('data-decision="D901"');
    expect(decisionAt).toBeGreaterThanOrEqual(0);
    const decisionLi = html.slice(
      decisionAt,
      html.indexOf("</li>", decisionAt),
    );
    expect(decisionLi).not.toContain("Showcase");
  });
});
