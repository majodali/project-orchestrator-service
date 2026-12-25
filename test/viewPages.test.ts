import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { githubRateLimitTrackerForTests } from "../src/planRegister/defaultFetcher.js";
import {
  COMMIT_D4CBB7E,
  repositoryd4cbb7e,
} from "./support/fixturesd4cbb7e.js";
import { journalPathFor, previousMonth } from "../src/model/store.js";
import type { State } from "../src/model/schema.js";
import {
  decision,
  node,
  sampleState,
  stateJson,
  task,
} from "./support/states.js";
import {
  FakeRepository,
  NOW,
  OWNER,
  REPO,
  SHA_A,
  SHA_B,
  attributeText,
  expectGithubLinksOpenInNewTab,
  expectLinksPinned,
  expectViewHeaders,
  textOf,
  validCookie,
  viewEnv,
} from "./support/view.js";

/**
 * The web view over the state file (the rebuild plan, milestone 2):
 * the tree page, the node page and the task page, each reading
 * `orchestration/state.json` at one commit; the tree and node pages
 * also read the current and previous month's journal file at the
 * same commit, for the open `merge-watch-failed` reports beside the
 * commit-check line
 * (P2-N080, C2).
 */

const ORIGINAL_ENV = { ...process.env };

function appOver(repo: FakeRepository) {
  return createApp({ view: { reader: repo, now: () => NOW } });
}

function sampleRepo(): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(sampleState()));
  return repo;
}

const WATCH_SHA = "1".repeat(40);
const WATCH_REPO = "majodali/project-orchestrator-service";

/** A repository whose merge watch (P2-N080, C1) found P1-N002's merge
 * failing, and opened D100 to report it: a fixture for the landing
 * and node pages' open `merge-watch-failed` section (C2). `answered`
 * closes D100 as the owner would, which the pages must then drop. */
function failedWatchRepo(opts: { answered?: boolean } = {}): FakeRepository {
  const state = sampleState();
  state.decisions.push(
    decision({
      id: "D100",
      node: "P1-N002",
      question:
        `Post-merge check failed: repository ${WATCH_REPO}, commit ${WATCH_SHA}, ` +
        `pull request ${WATCH_REPO}#9 merged, node P1-N002 completed. ` +
        `Failing: CI (https://github.com/${WATCH_REPO}/actions/runs/9). ` +
        "That commit is still the default branch's head.",
      default: "rerun the failed run",
      ...(opts.answered
        ? {
            chosen: "accept that the commit is not live",
            decided: "2026-10-30",
          }
        : {}),
    }),
  );
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
  repo.setFile(
    SHA_A,
    journalPathFor(NOW),
    [
      JSON.stringify({
        event: "merge-watch",
        ts: "2026-10-29T10:00:00Z",
        repository: WATCH_REPO,
        sha: WATCH_SHA,
        pr: `${WATCH_REPO}#9`,
        node: "P1-N002",
        task: null,
        session: null,
      }),
      JSON.stringify({
        event: "merge-watch-failed",
        ts: "2026-10-29T10:05:00Z",
        repository: WATCH_REPO,
        sha: WATCH_SHA,
        decision: "D100",
        failing: [
          {
            name: "CI",
            detailsUrl: `https://github.com/${WATCH_REPO}/actions/runs/9/job/99`,
          },
        ],
      }),
    ]
      .map((l) => `${l}\n`)
      .join(""),
  );
  return repo;
}

const DEPLOY_SHA = "2".repeat(40);
const DEPLOY_REPO = "majodali/project-orchestrator";
const DEPLOY_RUN_ID = "47714296230";

/** A repository with one open deployment wait (P5-N096 child A;
 * D601): a `deployment-wait` line the `deployment_review` webhook
 * would have written. `matched` adds a `merge-watch` line whose head
 * commit names the node the wait belongs to; `cleared` adds the
 * closing line. */
function deploymentWaitRepo(
  opts: { matched?: boolean; cleared?: boolean } = {},
): FakeRepository {
  const repo = new FakeRepository();
  repo.heads.set("main", SHA_A);
  repo.setFile(SHA_A, "orchestration/state.json", stateJson(sampleState()));
  const lines = [
    JSON.stringify({
      event: "deployment-wait",
      ts: "2026-10-29T10:00:00Z",
      repository: DEPLOY_REPO,
      runId: DEPLOY_RUN_ID,
      workflow: "Ops apply",
      environment: "operations",
      sha: DEPLOY_SHA,
      url: `https://github.com/${DEPLOY_REPO}/actions/runs/${DEPLOY_RUN_ID}`,
    }),
  ];
  if (opts.matched) {
    lines.push(
      JSON.stringify({
        event: "merge-watch",
        ts: "2026-10-29T09:55:00Z",
        repository: DEPLOY_REPO,
        sha: DEPLOY_SHA,
        pr: `${DEPLOY_REPO}#200`,
        node: "P1-N002",
        task: null,
        session: null,
      }),
    );
  }
  if (opts.cleared) {
    lines.push(
      JSON.stringify({
        event: "deployment-wait-cleared",
        ts: "2026-10-29T11:00:00Z",
        repository: DEPLOY_REPO,
        runId: DEPLOY_RUN_ID,
        status: "completed",
        conclusion: "success",
      }),
    );
  }
  repo.setFile(SHA_A, journalPathFor(NOW), lines.map((l) => `${l}\n`).join(""));
  return repo;
}

async function get(app: ReturnType<typeof createApp>, path: string) {
  const res = await app.request(path, { headers: { Cookie: validCookie() } });
  return { res, html: await res.text() };
}

/** The text of the `<dd data-field="name">` element. */
function fieldText(html: string, name: string): string {
  const at = html.indexOf(`data-field="${name}"`);
  const start = html.indexOf(">", at) + 1;
  return textOf(html.slice(start, html.indexOf("</dd>", start)));
}

/** A node row's own `data-mark` value (node P5-N064, C2), or null when
 * the row carries none (`in-progress`, `parked`): the row's own
 * content sits between its `data-node="<id>"` opening tag and the
 * next row's, nested children included. */
function markOf(html: string, nodeId: string): string | null {
  const at = html.indexOf(`data-node="${nodeId}"`);
  if (at < 0) return null;
  const nextLi = html.indexOf("<li data-node=", at + 1);
  const window = nextLi >= 0 ? html.slice(at, nextLi) : html.slice(at);
  const m = /data-mark="([^"]+)"/.exec(window);
  return m ? m[1]! : null;
}

/** A node row's own children's bar (node P5-N065, C3): its accessible
 * name and each segment's width, as a percentage of the bar's own
 * `viewBox` (an SVG, not a `<div>` sized by inline style — the
 * policy blocks that; ./src/view/parts.ts's `childrenBar`), in the
 * row's markup order (`GUTTER_MARK_ORDER`'s fixed order); null when
 * the row carries no bar at all — "No descendants, no bar." Reuses
 * `markOf`'s windowing: the row's own content, nested children
 * included, sits before the next row's `<li data-node=`. */
function barOf(
  html: string,
  nodeId: string,
): { label: string; widths: number[] } | null {
  const at = html.indexOf(`data-node="${nodeId}"`);
  if (at < 0) return null;
  const nextLi = html.indexOf("<li data-node=", at + 1);
  const window = nextLi >= 0 ? html.slice(at, nextLi) : html.slice(at);
  const barAt = window.indexOf("data-bar");
  if (barAt < 0) return null;
  const label = /aria-label="([^"]*)"/.exec(window.slice(barAt))?.[1] ?? "";
  const viewBox = /viewBox="0 0 (\d+) /.exec(window.slice(barAt))?.[1];
  const units = viewBox ? Number(viewBox) : 1000;
  const widths = [...window.matchAll(/<rect[^>]*\bwidth="([\d.]+)"/g)].map(
    (m) => (Number(m[1]) / units) * 100,
  );
  return { label, widths };
}

/** Every `data-<name>` element's text, in page order. */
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

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("the tree page", () => {
  it("reads the state file and the journal, at the SHA the ref resolved to", async () => {
    const repo = sampleRepo();
    const { res, html } = await get(appOver(repo), `/view/${OWNER}/${REPO}`);
    expect(res.status).toBe(200);
    expectViewHeaders(res);
    // The journal read is for the open merge-watch-failed reports
    // (P2-N080, C2, criterion 4), bounded to the current and
    // previous month (P2-N133); this fixture sets neither file, so
    // both read as absent and the page shows none.
    expect(repo.readCalls).toEqual([
      { sha: SHA_A, path: "orchestration/state.json" },
      { sha: SHA_A, path: "orchestration/orchestrator.json" },
      { sha: SHA_A, path: journalPathFor(previousMonth(NOW)) },
      { sha: SHA_A, path: journalPathFor(NOW) },
    ]);
    expect(attributeText(html, "data-sha")).toBe(SHA_A);
    expect(textOf(attributeText(html, "data-source") ?? "")).toContain(
      "orchestration/state.json at aaaaaaa",
    );
    expect(html).toContain('<script src="/view/app.js" defer></script>');
  });

  it("carries no GitHub-allowance line before any call has answered with the headers (node P2-N289, criterion 14)", async () => {
    githubRateLimitTrackerForTests().resetForTests();
    const { html } = await get(appOver(sampleRepo()), `/view/${OWNER}/${REPO}`);
    expect(html).toContain('data-github-calls-left="none"');
  });

  it("shows the allowance last seen on any call in the header (node P2-N289, criterion 14)", async () => {
    const tracker = githubRateLimitTrackerForTests();
    tracker.record({
      ok: true,
      status: 200,
      headers: {
        get: (name: string) =>
          ({
            "x-ratelimit-remaining": "4321",
            "x-ratelimit-limit": "5000",
            "x-ratelimit-reset": "1800000000",
          })[name.toLowerCase()] ?? null,
      },
    } as unknown as Response);
    try {
      const { html } = await get(
        appOver(sampleRepo()),
        `/view/${OWNER}/${REPO}`,
      );
      expect(html).toContain('data-github-calls-left="4321"');
      expect(html).toContain("4321 / 5000");
      expect(html).toContain(
        `data-github-calls-reset="${new Date(1800000000 * 1000).toISOString()}"`,
      );
    } finally {
      tracker.resetForTests();
    }
  });

  it("opens with band 1's status chips and the project decisions, then the tree as the primary view (node P5-N063, C1)", async () => {
    const { html } = await get(appOver(sampleRepo()), `/view/${OWNER}/${REPO}`);
    // The four counts band 1's chips carry, under the same
    // `data-count-*` attribute names the old counts line used.
    expect(html).toContain('data-count-owner="2"');
    expect(html).toContain('data-count-blocked="1"');
    expect(html).toContain('data-count-flight="1"');
    expect(html).toContain('data-count-ready="1"');
    expect(all(html, "data-open-decision")[0]).toContain(
      "D002 A project decision with no node? Default: yes",
    );
    // The three lists ("Needs you", "Ready", "Running") are gone: band
    // 1, then the project decisions and the "next" control, lead
    // straight into the tree.
    expect(html).not.toContain("data-landing");
    expect(html).not.toContain("data-needs-you");
    expect(html).not.toContain("data-ready");
    expect(html).not.toContain("data-running");
    const band1At = html.indexOf('data-band="project"');
    const summaryAt = html.indexOf("data-summary");
    const controlAt = html.indexOf("data-attention-control", summaryAt);
    expect(band1At).toBeGreaterThanOrEqual(0);
    expect(band1At).toBeLessThan(summaryAt);
    expect(summaryAt).toBeLessThan(controlAt);
    expect(controlAt).toBeLessThan(html.indexOf("data-tree", controlAt));
  });

  it("carries the notice control beside a project decision's own form (P5-N112)", async () => {
    const { html } = await get(appOver(sampleRepo()), `/view/${OWNER}/${REPO}`);
    const rowStart = html.indexOf('data-open-decision="D002"');
    const row = html.slice(rowStart, html.indexOf("</li>", rowStart));
    expect(row).toContain('data-decision-notice="D002"');
    expect(row).toContain(
      `action="/view/${OWNER}/${REPO}/decision/D002/notice"`,
    );
  });

  it("offers the control that moves to the next node that needs the owner, counted and enabled when something does", async () => {
    const { html } = await get(appOver(sampleRepo()), `/view/${OWNER}/${REPO}`);
    // Two gated and one open decision on a node below: three nodes
    // whose own status needs the owner (P1-N003 and P1-N008 are
    // gated; P1-N003 also carries the open decision, so it counts
    // once).
    expect(html).toContain(
      '<button type="button" data-next-attention>Next node that needs you (2)</button>',
    );
  });

  it("disables the control when nothing needs the owner", async () => {
    const state: State = {
      schema: 0,
      project: "majodali/project-orchestrator",
      nodes: [
        node({
          id: "P1-N001",
          title: "A quiet root",
          stage: "done",
          done: "2026-01-01",
        }),
      ],
      tasks: [],
      decisions: [],
    };
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), `/view/${OWNER}/${REPO}`);
    expect(html).toContain(
      '<button type="button" data-next-attention disabled>Nothing needs you</button>',
    );
  });

  it("shows every node in its tree with its mark and identifier, one line each (node P5-N063, C1, criterion 4; node P5-N064, C2, criterion 3)", async () => {
    const { html } = await get(appOver(sampleRepo()), `/view/${OWNER}/${REPO}`);
    // Bounded at the panel (node P5-N068, C6): with nothing selected
    // it now carries the owner's queue, which badges its own nodes
    // the same way a tree row does, and would otherwise be counted
    // twice by the open-ended match below.
    const tree = html.slice(
      html.indexOf("data-tree"),
      html.indexOf("<aside data-node-panel"),
    );
    const ids = [
      "P1-N001",
      "P1-N002",
      "P1-N003",
      "P1-N004",
      "P1-N005",
      "P1-N006",
      "P1-N007",
      "P1-N008",
      "P2-N001",
    ];
    expect(all(tree, "data-node-id")).toEqual(ids);
    // D438's "Nine classes six marks" (node P5-N064, C2): the nine
    // NodeClass values map to the gutter's six marks, `in-progress`
    // and `parked` carrying none — this change replaces the assertion
    // the old nine-class badge carried here (D451, RU-014 by analogy);
    // the same mapping, over a fixture built to carry all nine, is
    // src/view/preview/gutterMarkCheck.ts's own criterion 3.
    expect(ids.map((id) => markOf(tree, id))).toEqual([
      null, // in-progress
      "done",
      "needs you", // gated
      "running", // in-flight
      "waiting",
      "ready", // actionable
      "blocked",
      "needs you", // gated, start: approve
      null, // parked
    ]);
    // The outcome sentence, the hold's reason, the stage word and the
    // "N … below" flags are gone from the row's visible text (the
    // specification's "What is removed from the page"): the node
    // panel carries the outcome and the hold's reason instead
    // (test/viewNodePanel.test.ts). The outcome itself now sits on
    // each row as `data-outcome`, read only by the search box (node
    // P5-N067, C5, ../src/view/appScript.ts), so this narrows from "no
    // data-outcome anywhere" to "present only as an attribute, never
    // as visible text" (D451, RU-014 by analogy).
    expect(tree).toContain("data-outcome=");
    const treeWithoutOutcomeAttrs = tree.replace(/ data-outcome="[^"]*"/g, "");
    expect(treeWithoutOutcomeAttrs).not.toContain("exists and works");
    expect(tree).not.toContain("data-hold");
    expect(tree).not.toContain('class="stage"');
    expect(tree).not.toContain('class="flag');
    expect(expectLinksPinned(html, undefined).pageLinks).toBeGreaterThan(5);
  });

  it("carries a children's bar on a parent row, counting its descendants by status, in the six statuses' fixed order (node P5-N065, C3, criteria 1 and 3)", async () => {
    const { html } = await get(appOver(sampleRepo()), `/view/${OWNER}/${REPO}`);
    const tree = html.slice(html.indexOf("data-tree"));
    // P1-N001's seven children cover the six marks (needs you twice:
    // P1-N003 is gated, P1-N008 needs a go-ahead): the bar's segments
    // sit in GUTTER_MARK_ORDER regardless, each width proportional to
    // its count over the seven.
    const bar = barOf(tree, "P1-N001");
    expect(bar).not.toBeNull();
    expect(bar!.label).toBe(
      "2 needs you, 1 blocked, 1 running, 1 ready, 1 waiting, 1 done",
    );
    expect(bar!.widths).toHaveLength(6);
    expect(bar!.widths[0]).toBeCloseTo((2 / 7) * 100, 5);
    for (const w of bar!.widths.slice(1))
      expect(w).toBeCloseTo((1 / 7) * 100, 5);
  });

  it("carries no bar on a leaf row — no descendants, no bar (node P5-N065, C3)", async () => {
    const { html } = await get(appOver(sampleRepo()), `/view/${OWNER}/${REPO}`);
    const tree = html.slice(html.indexOf("data-tree"));
    expect(barOf(tree, "P1-N006")).toBeNull();
    expect(barOf(tree, "P2-N001")).toBeNull();
  });

  it("counts a bar over the whole subtree below a node, not just its immediate children (node P5-N065, C3, the specification's 'The children's bar')", async () => {
    // A deep, lopsided shape: a parent whose one child is itself the
    // parent of three, the case the specification names by name — a
    // bar counting children, not descendants, would show the
    // in-progress child alone and say nothing.
    const state: State = {
      schema: 0,
      project: "majodali/project-orchestrator",
      nodes: [
        node({ id: "P1-N001", title: "A deep parent", stage: "broken-down" }),
        node({
          id: "P1-N002",
          title: "A broken-down middle child",
          stage: "broken-down",
          parent: "P1-N001",
        }),
        node({
          id: "P1-N003",
          title: "A finished grandchild",
          stage: "done",
          parent: "P1-N002",
          done: "2026-10-01",
        }),
        node({
          id: "P1-N004",
          title: "Another finished grandchild",
          stage: "done",
          parent: "P1-N002",
          done: "2026-10-01",
        }),
        node({
          id: "P1-N005",
          title: "A third finished grandchild",
          stage: "done",
          parent: "P1-N002",
          done: "2026-10-01",
        }),
      ],
      tasks: [],
      decisions: [],
    };
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}?open=all`,
    );
    const tree = html.slice(html.indexOf("data-tree"));
    const bar = barOf(tree, "P1-N001");
    expect(bar!.label).toBe(
      "0 needs you, 0 blocked, 0 running, 0 ready, 0 waiting, 3 done",
    );
    expect(bar!.widths).toEqual([0, 0, 0, 0, 0, 100]);
  });

  it("marks what waits on the owner in context: the row, and a decision count under its node (node P5-N063, C1, criteria 4 and 6)", async () => {
    const { html } = await get(appOver(sampleRepo()), `/view/${OWNER}/${REPO}`);
    const tree = html.slice(html.indexOf("data-tree"));
    // The gated row is highlighted, and its one open decision is a
    // count, never its question (criterion 6: no decision's question,
    // default or answer form inside the tree).
    const gatedRow = tree.slice(
      tree.indexOf('data-node="P1-N003"'),
      tree.indexOf('data-node="P1-N004"'),
    );
    expect(gatedRow).toContain('class="leaf attention"');
    expect(gatedRow).toContain('data-decisions-of="P1-N003">1<');
    expect(gatedRow).not.toContain("Which store holds the answers?");
    expect(gatedRow).not.toContain("git");
    // A row that needs nothing is not highlighted.
    const doneRow = tree.slice(
      tree.indexOf('data-node="P1-N002"'),
      tree.indexOf('data-node="P1-N003"'),
    );
    expect(doneRow).not.toContain("attention");
    // Only a node whose own status needs the owner carries the
    // control's own hook (the "next" button, ../src/view/appScript.ts).
    expect(gatedRow).toContain("data-attention");
    expect(doneRow).not.toContain("data-attention");
  });

  it("marks a node that finished inside D222's quasi window with a visual edge, never a text flag (node P5-N063, C1, criterion 4)", async () => {
    const { html } = await get(appOver(sampleRepo()), `/view/${OWNER}/${REPO}`);
    const tree = html.slice(html.indexOf("data-tree"));
    // T001 and T003 closed on P1-N002 at exactly `NOW`
    // (./support/states.ts's `task`), so it is quasi-finished: an
    // attribute on the `<li>` itself (D438's "Nine classes six
    // marks"), no text in the row.
    const doneRow = tree.slice(
      tree.indexOf('data-node="P1-N002"'),
      tree.indexOf('data-node="P1-N003"'),
    );
    expect(doneRow).toContain("data-quasi");
    expect(doneRow).not.toContain("recently finished");
    expect(doneRow).not.toContain('class="flag');
    const readyRow = tree.slice(
      tree.indexOf('data-node="P1-N006"'),
      tree.indexOf('data-node="P1-N007"'),
    );
    expect(readyRow).not.toContain("data-quasi");
  });

  it("marks a node whose own task closed needs-judgment or blocked more strongly than one that simply advanced, by the quasi edge's strength (the specification's 'Nodes worked on unattended, and rework')", async () => {
    const state = sampleState();
    state.tasks.push(
      task({
        id: "T004",
        node: "P1-N006",
        status: "needs-judgment",
        summary: "Could not finish without the owner.",
      }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), `/view/${OWNER}/${REPO}`);
    const tree = html.slice(html.indexOf("data-tree"));
    const questionedRow = tree.slice(
      tree.indexOf('data-node="P1-N006"'),
      tree.indexOf('data-node="P1-N007"'),
    );
    expect(questionedRow).toContain("data-quasi-strong");
    // The node that simply advanced still carries the plain edge, not
    // the stronger one.
    const doneRow = tree.slice(
      tree.indexOf('data-node="P1-N002"'),
      tree.indexOf('data-node="P1-N003"'),
    );
    expect(doneRow).toContain("data-quasi");
    expect(doneRow).not.toContain("data-quasi-strong");
  });

  it("unfolds the paths to what waits on the owner by default, and the other modes on request", async () => {
    // A deeper tree: the gated node sits under a child of the root, beside a folded sibling.
    const state = sampleState();
    state.nodes.push(
      node({
        id: "P1-N010",
        title: "A middle node with work below",
        stage: "broken-down",
        parent: "P1-N001",
      }),
      node({
        id: "P1-N011",
        title: "A gated grandchild",
        stage: "planned",
        parent: "P1-N010",
        hold: { kind: "gated", reason: "review" },
      }),
      node({
        id: "P1-N012",
        title: "A quiet middle node",
        stage: "broken-down",
        parent: "P1-N001",
      }),
      node({
        id: "P1-N013",
        title: "A quiet grandchild in flight",
        stage: "executing",
        parent: "P1-N012",
      }),
      node({
        id: "P1-N014",
        title: "A quiet grandchild",
        stage: "identified",
        parent: "P1-N012",
        outcome: null,
      }),
    );
    state.tasks.push(
      task({
        id: "T004",
        node: "P1-N013",
        status: "open",
        closed: null,
        ref: null,
        summary: null,
      }),
    );
    // A second root with nothing waiting below it folds in the default mode.
    state.nodes.push(
      node({
        id: "P2-N002",
        title: "A quiet part of the second line",
        stage: "identified",
        parent: "P2-N001",
        outcome: null,
      }),
    );
    state.nodes.find((n) => n.id === "P2-N001")!.stage = "broken-down";
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const app = appOver(repo);
    const detailsOf = (html: string, id: string): string =>
      /<details( open)?>/.exec(
        html.slice(html.indexOf(`data-node="${id}"`)),
      )![0];

    const owner = (await get(app, `/view/${OWNER}/${REPO}`)).html;
    expect(detailsOf(owner, "P1-N001")).toBe("<details open>");
    expect(detailsOf(owner, "P2-N001")).toBe("<details>");
    expect(detailsOf(owner, "P1-N010")).toBe("<details open>");
    expect(detailsOf(owner, "P1-N012")).toBe("<details>");

    const active = (await get(app, `/view/${OWNER}/${REPO}?open=active`)).html;
    expect(detailsOf(active, "P1-N010")).toBe("<details open>");
    expect(detailsOf(active, "P1-N012")).toBe("<details open>");

    const all_ = (await get(app, `/view/${OWNER}/${REPO}?open=all`)).html;
    expect(all_).not.toContain("<details>");

    const roots = (await get(app, `/view/${OWNER}/${REPO}?open=roots`)).html;
    expect(detailsOf(roots, "P1-N001")).toBe("<details open>");
    expect(detailsOf(roots, "P1-N010")).toBe("<details>");
    // `?open=` still works server-side with no visible mode-switcher
    // (node P5-N063, C1, retired the four fold-preset links; the
    // specification: "replaced by search and Collapse all", neither
    // built yet, D439): an unrecognised value falls back to "owner".
    const unknown = (await get(app, `/view/${OWNER}/${REPO}?open=whatever`))
      .html;
    expect(detailsOf(unknown, "P1-N001")).toBe("<details open>");
    expect(detailsOf(unknown, "P1-N010")).toBe("<details open>");
    expect(detailsOf(unknown, "P1-N012")).toBe("<details>");
  });

  it("carries the received ref on every page link", async () => {
    const repo = sampleRepo();
    repo.heads.set("feature", SHA_A);
    const { html } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}?ref=feature&open=all`,
    );
    expectLinksPinned(html, "feature");
    // The reload link, in band 1's now-collapsed provenance control.
    expect(html).toContain(`href="/view/${OWNER}/${REPO}?ref=feature"`);
  });

  it("lists the problems check reports, and renders nothing else when the file fails the schema", async () => {
    const repo = sampleRepo();
    const state = sampleState();
    state.nodes[1]!.outcome = null; // a done node with no outcome: invariant 4
    state.lines = {
      P1: { name: "The first line", purpose: "x" },
      P2: { name: "The second line", purpose: "y" },
    };
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(appOver(repo), `/view/${OWNER}/${REPO}`);
    expect(all(html, "data-problem")).toEqual([
      expect.stringContaining(
        "violation, invariant 4, P1-N002: is done and has no outcome sentence",
      ),
    ]);
    expect(html).toContain("data-tree");

    repo.setFile(
      SHA_A,
      "orchestration/state.json",
      '{"schema": 0, "nodes": "nope"}',
    );
    const broken = await get(appOver(repo), `/view/${OWNER}/${REPO}`);
    expect(broken.res.status).toBe(200);
    expect(broken.html).not.toContain("data-tree");
    expect(all(broken.html, "data-problem").join("\n")).toContain(
      "invariant 1",
    );

    repo.setFile(SHA_A, "orchestration/state.json", "not json");
    const notJson = await get(appOver(repo), `/view/${OWNER}/${REPO}`);
    expect(all(notJson.html, "data-problem")[0]).toContain(
      "orchestration/state.json is not JSON",
    );
  });

  it("answers the error page when the state file is missing at the commit", async () => {
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_B);
    const { res, html } = await get(appOver(repo), `/view/${OWNER}/${REPO}`);
    expect(res.status).toBe(404);
    expect(attributeText(html, "data-failing-file")).toBe(
      "orchestration/state.json",
    );
  });

  it("names an open merge-watch-failed report beside the commit-check line (P2-N080, C2)", async () => {
    const { html } = await get(
      appOver(failedWatchRepo()),
      `/view/${OWNER}/${REPO}`,
    );
    const lines = all(html, "data-merge-watch-failed");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(WATCH_REPO);
    expect(lines[0]).toContain(WATCH_SHA.slice(0, 7));
    expect(lines[0]).toContain("CI");
    expect(lines[0]).toContain("P1-N002");
    // "Beside" the header: right after it (in band 1's now-collapsed
    // provenance), ahead of band 3's tree.
    const headerEnd = html.indexOf("</header>");
    const sectionAt = html.indexOf("data-merge-watch-failures");
    expect(sectionAt).toBeGreaterThan(headerEnd);
    expect(sectionAt).toBeLessThan(html.indexOf('data-band="work"'));
  });

  it("names the run and links its own summary page, not the failing check's job page (P2-N235, criterion 5)", async () => {
    const { html } = await get(
      appOver(failedWatchRepo()),
      `/view/${OWNER}/${REPO}`,
    );
    const lines = all(html, "data-merge-watch-failed");
    expect(lines[0]).toContain("run #9");
    expect(html).toContain(
      `href="https://github.com/${WATCH_REPO}/actions/runs/9"`,
    );
  });

  it("shows no merge-watch-failed section when there is no open report", async () => {
    const { html } = await get(appOver(sampleRepo()), `/view/${OWNER}/${REPO}`);
    expect(html).not.toContain("data-merge-watch-failures");
  });

  it("drops a merge-watch-failed report once the owner has answered its decision", async () => {
    const { html } = await get(
      appOver(failedWatchRepo({ answered: true })),
      `/view/${OWNER}/${REPO}`,
    );
    expect(html).not.toContain("data-merge-watch-failures");
  });

  it("carries the rerun-failed-run button for the run its own failing check names (node P2-N234)", async () => {
    const { html } = await get(
      appOver(failedWatchRepo()),
      `/view/${OWNER}/${REPO}`,
    );
    expect(html).toContain('data-operation="rerun-failed-run"');
    expect(html).toContain('data-run="9"');
    expect(html).toContain(
      `action="/view/${OWNER}/${REPO}/node/P1-N002/operation"`,
    );
  });

  it("names the run's own repository in the button, not the page's project, when they differ (node P2-N234 rework)", async () => {
    const { html } = await get(
      appOver(failedWatchRepo()),
      `/view/${OWNER}/${REPO}`,
    );
    expect(WATCH_REPO).not.toBe(`${OWNER}/${REPO}`);
    expect(html).toContain(
      `<input type="hidden" name="repository" value="${WATCH_REPO}">`,
    );
  });

  it("carries its own notice control, its place the tree page itself (P5-N112)", async () => {
    const { html } = await get(appOver(sampleRepo()), `/view/${OWNER}/${REPO}`);
    expect(html).toContain(`data-page-notice="/view/${OWNER}/${REPO}"`);
    expect(html).toContain(`action="/view/${OWNER}/${REPO}/notice"`);
  });
});

describe("the plan page's deployment-wait section (P5-N096 child A; D601)", () => {
  it("names the repository, workflow, environment, head commit, wait and link, beside the failed-checks section", async () => {
    const { html } = await get(
      appOver(deploymentWaitRepo()),
      `/view/${OWNER}/${REPO}`,
    );
    const lines = all(html, "data-deployment-wait");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(DEPLOY_REPO);
    expect(lines[0]).toContain("Ops apply");
    expect(lines[0]).toContain("operations");
    expect(lines[0]).toContain(DEPLOY_SHA.slice(0, 7));
    expect(lines[0]).toContain("waiting 1d2h");
    // Criterion 12 requires the run link to open in a new tab with
    // rel="noopener", unlike the tree page's own merge-watch-failed
    // section, which carries no such requirement.
    expect(html).toContain(
      `href="https://github.com/${DEPLOY_REPO}/actions/runs/${DEPLOY_RUN_ID}" target="_blank" rel="noopener">review the run</a>`,
    );
    const headerEnd = html.indexOf("</header>");
    const sectionAt = html.indexOf("data-deployment-waits");
    expect(sectionAt).toBeGreaterThan(headerEnd);
    expect(sectionAt).toBeLessThan(html.indexOf('data-band="work"'));
  });

  it("names and links the node whose merge made the wait's head commit, when a merge-watch line matches", async () => {
    const { html } = await get(
      appOver(deploymentWaitRepo({ matched: true })),
      `/view/${OWNER}/${REPO}`,
    );
    const lines = all(html, "data-deployment-wait");
    expect(lines[0]).toContain("P1-N002");
    expect(html).toContain(
      `href="/view/${OWNER}/${REPO}/node/P1-N002">P1-N002</a>`,
    );
  });

  it("names only the workflow, no node, when no merge-watch line matches", async () => {
    const { html } = await get(
      appOver(deploymentWaitRepo()),
      `/view/${OWNER}/${REPO}`,
    );
    const lines = all(html, "data-deployment-wait");
    expect(lines[0]).not.toContain("node <a");
  });

  it("shows no section when there is no open wait", async () => {
    const { html } = await get(appOver(sampleRepo()), `/view/${OWNER}/${REPO}`);
    expect(html).not.toContain("data-deployment-waits");
  });

  it("drops the row once a deployment-wait-cleared line closes it", async () => {
    const { html } = await get(
      appOver(deploymentWaitRepo({ cleared: true })),
      `/view/${OWNER}/${REPO}`,
    );
    expect(html).not.toContain("data-deployment-waits");
  });

  it("carries the matched node's own needs-you mark on its tree row, and counts it in the chip, while the wait stands (P5-N096 child B; D592)", async () => {
    const { html } = await get(
      appOver(deploymentWaitRepo({ matched: true })),
      `/view/${OWNER}/${REPO}`,
    );
    const tree = html.slice(html.indexOf("data-tree"));
    const matchedRow = tree.slice(
      tree.indexOf('data-node="P1-N002"'),
      tree.indexOf('data-node="P1-N003"'),
    );
    expect(matchedRow).toContain("data-attention");
    // The baseline (no wait at all, sampleRepo()) carries
    // data-count-owner="2" (P1-N003's own gated hold); the matched,
    // `done` node P1-N002 adds a third while its wait stands.
    expect(html).toContain('data-count-owner="3"');
  });

  it("drops the matched node's needs-you mark and its chip count once a deployment-wait-cleared line closes the wait", async () => {
    const { html } = await get(
      appOver(deploymentWaitRepo({ matched: true, cleared: true })),
      `/view/${OWNER}/${REPO}`,
    );
    const tree = html.slice(html.indexOf("data-tree"));
    const matchedRow = tree.slice(
      tree.indexOf('data-node="P1-N002"'),
      tree.indexOf('data-node="P1-N003"'),
    );
    expect(matchedRow).not.toContain("data-attention");
    expect(html).toContain('data-count-owner="2"');
  });
});

describe("the tree row and chip for a matched deployment wait (P5-N096 child B; D592)", () => {
  it("while the wait stands, the matched node's tree row carries the needs-you mark the view already has, and band 1's chip counts it", async () => {
    const { html } = await get(
      appOver(deploymentWaitRepo({ matched: true })),
      `/view/${OWNER}/${REPO}`,
    );
    const tree = html.slice(html.indexOf("data-tree"));
    const matchedRow = tree.slice(
      tree.indexOf('data-node="P1-N002"'),
      tree.indexOf('data-node="P1-N003"'),
    );
    expect(matchedRow).toContain("data-attention");
    // sampleState's baseline owner count is 2 (P1-N003, gated, and
    // P1-N008, waiting on a start approval); the matched, otherwise-done
    // P1-N002 adds a third, by reuse (D592).
    expect(html).toContain('data-count-owner="3"');
  });

  it("once a deployment-wait-cleared line closes the wait, the mark and the count are gone (criterion 4)", async () => {
    const { html } = await get(
      appOver(deploymentWaitRepo({ matched: true, cleared: true })),
      `/view/${OWNER}/${REPO}`,
    );
    const tree = html.slice(html.indexOf("data-tree"));
    const matchedRow = tree.slice(
      tree.indexOf('data-node="P1-N002"'),
      tree.indexOf('data-node="P1-N003"'),
    );
    expect(matchedRow).not.toContain("data-attention");
    expect(html).toContain('data-count-owner="2"');
  });
});

describe("the highlights panel (P5-N052)", () => {
  function stateWithHighlights(at: string, text = "Shipped it."): State {
    return {
      schema: 0,
      project: "majodali/example",
      nodes: [
        node({
          id: "P1-N001",
          title: "A root, done today",
          stage: "done",
          done: "2026-10-30",
        }),
        node({
          id: "P1-N002",
          title: "A root the owner must review",
          stage: "planned",
          hold: { kind: "gated", reason: "owner review" },
        }),
      ],
      tasks: [
        task({
          id: "T001",
          node: "P1-N002",
          status: "open",
          closed: null,
          ref: null,
          summary: null,
        }),
      ],
      decisions: [
        decision({
          id: "D001",
          node: "P1-N002",
          question: "Which way?",
          default: "yes",
        }),
      ],
      highlights: {
        text,
        at,
        session: "session_01BoUauR49MCSqFvb32nEK2Q",
        sha: SHA_B,
      },
    };
  }

  function repoWith(state: State): FakeRepository {
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    return repo;
  }

  it("renders the text verbatim, escaped, above the counts summary", async () => {
    const text = "Shipped <b>the release</b>, next: `the migration`.";
    const { html } = await get(
      appOver(repoWith(stateWithHighlights("2026-10-30T10:00:00Z", text))),
      `/view/${OWNER}/${REPO}`,
    );
    expect(html).toContain("data-highlights");
    // `attributeText` already unescapes once; the text itself is never
    // run through it a second time, or real `<b>`/`</b>` characters
    // reconstituted by that first unescape would themselves be read as
    // tags and stripped.
    expect(attributeText(html, "data-highlights-text")).toBe(text);
    // Escaped, not interpreted: no <b> or <code> element from the text.
    expect(html).not.toContain("<b>the release</b>");
    expect(html).not.toContain("<code>the migration</code>");
    // "Above the counts summary" now reads as "above band 3", since
    // node P5-N063 (C1) moved the highlights panel into band 2, ahead
    // of the tree (band 3, `data-band="work"`): the old counts line
    // (`data-summary`) is conditional now (only project decisions),
    // absent on this fixture.
    expect(html.indexOf("data-highlights")).toBeLessThan(
      html.indexOf('data-band="work"'),
    );
  });

  it("names how long ago it was written and by which kind of session, not stale under 24 hours", async () => {
    const { html } = await get(
      appOver(repoWith(stateWithHighlights("2026-10-30T10:00:00Z"))),
      `/view/${OWNER}/${REPO}`,
    );
    const meta = attributeText(html, "data-highlights-meta") ?? "";
    expect(meta).toContain("2 hours ago");
    // The kind, not the raw identifier: a Claude session is named as
    // one, never shown by its bare session id.
    expect(meta).toContain("a Claude session");
    expect(meta).not.toContain("session_01BoUauR49MCSqFvb32nEK2Q");
    expect(html).toContain(
      'href="https://claude.ai/code/session_01BoUauR49MCSqFvb32nEK2Q"',
    );
    // The page's own <style> names the `data-stale` selector regardless
    // of whether anything carries it, so the check is on the body, not
    // the whole page. `<body` (no `>`), since the landing page's own
    // `<body>` now carries a class (node P5-N063, C1).
    expect(html.slice(html.indexOf("<body"))).not.toContain("data-stale");
  });

  it("names the owner when the highlights were written in the view itself", async () => {
    const state = stateWithHighlights("2026-10-30T10:00:00Z");
    const { html } = await get(
      appOver(
        repoWith({
          ...state,
          highlights: {
            ...state.highlights!,
            session: "the owner, in the view",
          },
        }),
      ),
      `/view/${OWNER}/${REPO}`,
    );
    const meta = attributeText(html, "data-highlights-meta") ?? "";
    expect(meta).toContain("the owner, in the view");
  });

  it("marks the panel stale past 24 hours", async () => {
    const { html } = await get(
      appOver(repoWith(stateWithHighlights("2026-10-29T06:00:00Z"))), // 30h before NOW
      `/view/${OWNER}/${REPO}`,
    );
    expect(attributeText(html, "data-highlights")).not.toBeNull();
    expect(html.slice(html.indexOf("<body"))).toContain("data-stale");
    expect(attributeText(html, "data-highlights-meta")).toContain("stale");
  });

  it("shows the figures the service computes itself: done against total, recently finished, open tasks and decisions, and nodes waiting on the owner", async () => {
    const { html } = await get(
      appOver(repoWith(stateWithHighlights("2026-10-30T10:00:00Z"))),
      `/view/${OWNER}/${REPO}`,
    );
    const figures = attributeText(html, "data-highlights-figures") ?? "";
    expect(figures).toContain("1 of 2 work nodes done");
    expect(figures).toContain("1 finished in the last 24 hours");
    expect(figures).toContain("1 finished in the last 7 days");
    expect(figures).toContain("1 task open");
    expect(figures).toContain("1 decision open");
    expect(figures).toContain("1 node waiting on the owner");
  });

  it("shows nothing before the first highlights_set", async () => {
    const { html } = await get(appOver(sampleRepo()), `/view/${OWNER}/${REPO}`);
    expect(html).not.toContain("data-highlights");
  });
});

describe("the progress and velocity strip (P5-N066)", () => {
  // Relative to NOW (2026-10-30T12:00:00Z, test/support/view.ts): a
  // node done today, one 5 days ago, one 13 days ago (the oldest day
  // the 14-day chart carries), one done with no recorded `done` date
  // at all, and one on the second plan line done 19 days ago (older
  // than the chart's window) — so the done-against-total count (5)
  // differs from what the 14-day chart sums (3).
  function stripState(): State {
    return {
      schema: 0,
      project: "majodali/example",
      nodes: [
        node({
          id: "P1-N001",
          title: "Done today",
          stage: "done",
          done: "2026-10-30",
        }),
        node({
          id: "P1-N002",
          title: "Done 5 days ago",
          stage: "done",
          done: "2026-10-25",
        }),
        node({
          id: "P1-N003",
          title: "Done 13 days ago",
          stage: "done",
          done: "2026-10-17",
        }),
        node({
          id: "P1-N004",
          title: "Done before dates were recorded",
          stage: "done",
        }),
        node({ id: "P1-N005", title: "Not done", stage: "specified" }),
        node({
          id: "P2-N001",
          title: "Done 19 days ago, on P2",
          stage: "done",
          done: "2026-10-11",
        }),
        node({ id: "P2-N002", title: "Not done, on P2", stage: "specified" }),
      ],
      tasks: [
        task({
          id: "T001",
          node: "P1-N001",
          closed: "2026-10-30T10:00:00Z", // 2 hours before NOW
        }),
        task({
          id: "T002",
          node: "P1-N002",
          closed: "2026-10-25T00:00:00Z", // over a day before NOW
        }),
      ],
      decisions: [],
    };
  }

  function repoWith(state: State): FakeRepository {
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    return repo;
  }

  it("shows the done-against-total count and percentage, and the same per plan line (criterion 1)", async () => {
    const { html } = await get(
      appOver(repoWith(stripState())),
      `/view/${OWNER}/${REPO}`,
    );
    expect(attributeText(html, "data-progress-total")).toBe(
      "5 of 7 done (71%)",
    );
    expect(html).toContain('<li data-line-progress="P1">P1 4/5 (80%)</li>');
    expect(html).toContain('<li data-line-progress="P2">P2 1/2 (50%)</li>');
  });

  it("shows nodes done today and in 7 days, and tasks closed in 24 hours (criterion 2)", async () => {
    const { html } = await get(
      appOver(repoWith(stripState())),
      `/view/${OWNER}/${REPO}`,
    );
    const velocity = attributeText(html, "data-velocity") ?? "";
    expect(velocity).toContain("1 node done today");
    expect(velocity).toContain("2 nodes in 7 days");
    expect(velocity).toContain("1 task closed in 24 hours");
  });

  it("charts nodes done per day over the last 14 days, oldest first, counting only nodes with a done date (criterion 3)", async () => {
    const { html } = await get(
      appOver(repoWith(stripState())),
      `/view/${OWNER}/${REPO}`,
    );
    expect(html).toContain("data-velocity-chart");
    const label = attributeText(html, "data-velocity-chart") ?? "";
    // Oldest first: index 0 is 2026-10-17 (P1-N003), index 8 is
    // 2026-10-25 (P1-N002), index 13 is 2026-10-30, today (P1-N001).
    // P1-N004 (no done date) and P2-N001 (19 days ago, outside the
    // window) carry no bar.
    expect(label).toBe("");
    expect(html).toContain(
      "nodes done per day, the last 14 days: 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1",
    );
    expect(html).toContain(
      "A node with no recorded <code>done</code> date is not counted.",
    );
  });
});

describe("the node page", () => {
  it("shows the node in its tree: crumbs, class, stage, outcome, position, dependencies, decisions and tasks", async () => {
    const { res, html } = await get(
      appOver(sampleRepo()),
      `/view/${OWNER}/${REPO}/node/P1-N003`,
    );
    expect(res.status).toBe(200);
    expect(attributeText(html, "data-crumbs")).toBe(
      "Plan › The first line of work",
    );
    expect(attributeText(html, "data-title")).toBe(
      "The part the owner reviewsP1-N003",
    );
    expect(attributeText(html, "data-stage")).toBe("planned");
    expect(attributeText(html, "data-hold")).toBe(
      "gated: owner review of the plan",
    );
    expect(attributeText(html, "data-outcome")).toBe(
      "The part the owner reviews exists and works.",
    );
    const field = (name: string): string => fieldText(html, name);
    expect(field("parent")).toContain("The first line of work");
    expect(field("children")).toContain("none");
    expect(field("documents")).toContain("plan: docs/plans/third.md");
    expect(field("documents")).toContain("spec: docs/specs/third.md");
    expect(html).toContain(`/blob/${SHA_A}/docs/plans/third.md`);
    expect(all(html, "data-decision")).toEqual([
      expect.stringContaining("D001 Which store holds the answers?"),
    ]);
    expect(textOf(html)).toContain("No task has run on this node");
    expectLinksPinned(html, undefined);
    expectGithubLinksOpenInNewTab(html);
  });

  it("lists a node's own live watches, each with who set it, when, why, its expiry and its mailbox (P5-N043, criterion 11)", async () => {
    const repo = sampleRepo();
    repo.setFile(
      SHA_A,
      journalPathFor(NOW),
      JSON.stringify({
        ts: "2026-10-30T10:00:00Z",
        event: "watch-set",
        id: "WA-001",
        node: "P1-N003",
        condition: { type: "stage", stages: ["done"] },
        session: "session_abcdefghij123456",
        sessionBody: "abcdefghij123456",
        mailbox: "majodali/project-orchestrator#149",
        reason: "tell me when it ships",
        expiresAt: "2026-10-31T10:00:00Z",
        repeating: false,
      }) + "\n",
    );
    const { html } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N003`,
    );
    expect(all(html, "data-watch")).toEqual([
      expect.stringContaining("WA-001"),
    ]);
    const section = html.slice(html.indexOf("data-watches"));
    expect(section).toContain("WA-001");
    expect(section).toContain("reaches done");
    expect(section).toContain("tell me when it ships");
    expect(section).toContain("session_abcdefghij123456");
    expect(section).toContain("2026-10-31T10:00:00Z");
    expect(section).toContain("majodali/project-orchestrator#149");
  });

  it("shows no watches section for a node with none", async () => {
    const { html } = await get(
      appOver(sampleRepo()),
      `/view/${OWNER}/${REPO}/node/P1-N003`,
    );
    expect(html).not.toContain("data-watches");
  });

  it("shows an open task's quiet badge, with the minutes quiet and the session (P2-N211, criterion 3)", async () => {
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
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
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
    const { html } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N004`,
    );
    expect(html).toContain('data-task="T900"');
    expect(html).toContain('data-quiet="60"');
    expect(html).toContain("data-quiet-badge");
    expect(html).toContain("quiet 60m");
    expect(html).toContain("session_abc");
  });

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

  it("shows the last activity, the progress note, the ETA and the deadline, beside the quiet badge (P2-N272, criteria 1 and 3)", async () => {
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
    const { html } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N004`,
    );
    expect(html).toContain("data-quiet-badge");
    expect(html).toContain("data-task-deadline");
    expect(html).toContain('data-deadline-from="eta"');
    expect(html).toContain('data-deadline-at="2026-10-30T13:10:00Z"');
    expect(html).toContain("Last activity 10 minutes ago.");
    expect(html).toContain("Making progress.");
    expect(html).toContain("ETA 2026-10-30T13:00:00Z.");
    expect(html).toContain("Deadline 2026-10-30T13:10:00Z (eta).");
  });

  it("shows the deadline without an empty marker for a task with no lastUpdate (P2-N272, criterion 4)", async () => {
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(
      SHA_A,
      "orchestration/state.json",
      stateJson(stateWithOpenTask()),
    );
    const { html } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N004`,
    );
    expect(html).toContain("data-task-deadline");
    expect(html).toContain('data-deadline-from="cap"');
    expect(html).toContain("Deadline 2026-10-31T11:00:00Z (cap).");
    expect(html).not.toContain("ETA");
    expect(html).not.toContain("undefined");
  });

  it("shows no deadline row, and does not break the page, for an open task with no clock (P2-N272, criterion 4)", async () => {
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(
      SHA_A,
      "orchestration/state.json",
      stateJson(stateWithOpenTask({ opened: null })),
    );
    const { res, html } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N004`,
    );
    expect(res.status).toBe(200);
    expect(html).toContain('data-task="T900"');
    expect(html).not.toContain('data-task-deadline-for="T900"');
  });

  it("names what a node waits on and what waits on it, and its tasks with pull request links", async () => {
    const { html } = await get(
      appOver(sampleRepo()),
      `/view/${OWNER}/${REPO}/node/P1-N002`,
    );
    const field = (name: string): string => fieldText(html, name);
    expect(field("needed-by")).toContain("The part that is ready");
    expect(field("waits-on")).toContain("nothing recorded");
    expect(all(html, "data-task")).toEqual([
      expect.stringContaining("T001"),
      expect.stringContaining("T003"),
    ]);
    expect(html).toContain(
      "https://github.com/majodali/project-orchestrator-service/pull/18",
    );
    expect(all(html, "data-decision")[0]).toContain(
      "RU-001 Sketch or full implementation?",
    );
    expect(all(html, "data-decision")[0]).toContain("standing");
  });

  it("opens every github.com link in a new tab, with rel noopener (node P5-N089, criterion 1)", async () => {
    const { html } = await get(
      appOver(sampleRepo()),
      `/view/${OWNER}/${REPO}/node/P1-N002`,
    );
    // The page's own source line, commit link, document link and
    // pull-request link are all github.com links: every one of them
    // carries target="_blank" rel="noopener".
    expect(html).toContain("https://github.com/");
    expectGithubLinksOpenInNewTab(html);
  });

  it("links a task's session when it names a Claude session, and shows it plainly otherwise (X7)", async () => {
    const { html } = await get(
      appOver(sampleRepo()),
      `/view/${OWNER}/${REPO}/node/P1-N002`,
    );
    expect(html).toContain(
      'href="https://claude.ai/code/session_01BoUauR49MCSqFvb32nEK2Q"',
    );
    expect(html).toContain("session_01BoUauR49MCSqFvb32nEK2Q");
    // T003 has no session recorded: the cell is empty, no stray link.
    const sessionCells = all(html, "data-session");
    expect(sessionCells).toEqual(["session_01BoUauR49MCSqFvb32nEK2Q", ""]);
  });

  it("answers 404 for a node the state file lacks, naming the SHA", async () => {
    const { res, html } = await get(
      appOver(sampleRepo()),
      `/view/${OWNER}/${REPO}/node/P9-N999`,
    );
    expect(res.status).toBe(404);
    expect(attributeText(html, "data-not-found")).toBe(
      `No node P9-N999 in orchestration/state.json at ${SHA_A}.`,
    );
  });

  it("shows a node's repository when it is not the coordinating one, and nothing when it is (P2-N055)", async () => {
    const withRepo = sampleState();
    withRepo.nodes.find((n) => n.id === "P1-N003")!.repository =
      "majodali/project-orchestrator-service";
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(withRepo));
    const { html: elsewhere } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N003`,
    );
    expect(fieldText(elsewhere, "repository")).toBe(
      "majodali/project-orchestrator-service",
    );
    const { html: coordinating } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N002`,
    );
    expect(coordinating).not.toContain('data-field="repository"');
  });

  it("shows a note's paragraphs, numbered list and backtick code style as written (P2-N077)", async () => {
    const state = sampleState();
    state.nodes.push(
      node({
        id: "P1-N020",
        title: "Readable note node",
        stage: "identified",
        parent: "P1-N001",
        outcome: null,
        note: "Paragraph one.\n\nParagraph two.\n\n1. First item\n2. Second item\n\nSee `plan-state check`.",
      }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N020`,
    );
    expect(html).toContain("<code>plan-state check</code>");
    expect(attributeText(html, "data-note")).toBe(
      "Paragraph one.\n\nParagraph two.\n\n1. First item\n2. Second item\n\nSee plan-state check.",
    );
  });

  it("escapes a script tag and an ampersand in a note, even beside a backtick run (P2-N077)", async () => {
    const state = sampleState();
    state.nodes.push(
      node({
        id: "P1-N021",
        title: "Note with markup",
        stage: "identified",
        parent: "P1-N001",
        outcome: null,
        note: "Caution: <script>alert(1)</script> & more, as in `a & b`.",
      }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N021`,
    );
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("<code>a &amp; b</code>");
    expect(attributeText(html, "data-note")).toBe(
      "Caution: <script>alert(1)</script> & more, as in a & b.",
    );
  });

  it("shows a hold's reason and a decision's rationale with their line breaks and backtick code style (P2-N077)", async () => {
    const state = sampleState();
    state.nodes.find((n) => n.id === "P1-N007")!.hold = {
      kind: "blocked",
      reason: "No credential.\n\nAsk the owner for `AWS_PROFILE`.",
    };
    state.decisions.find((d) => d.id === "RU-001")!.rationale =
      "The contract is under discussion.\n\nSee `docs/rulings.md`.";
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const node1 = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N007`,
    );
    expect(attributeText(node1.html, "data-hold")).toBe(
      "blocked: No credential.\n\nAsk the owner for AWS_PROFILE.",
    );
    expect(node1.html).toContain("<code>AWS_PROFILE</code>");
    const node2 = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N002`,
    );
    const tagStart = node2.html.indexOf('<span class="pre note">');
    const rationale = node2.html.slice(
      tagStart,
      node2.html.indexOf("</span>", tagStart),
    );
    expect(rationale).toContain("<code>docs/rulings.md</code>");
    expect(textOf(rationale)).toContain(
      "The contract is under discussion.\n\nSee docs/rulings.md.",
    );
  });

  it("shows who answered a closed decision and the owner's words when a session gave them, and nothing for a decision closed before the fields existed (P5-N008)", async () => {
    const state = sampleState();
    state.decisions.push(
      decision({
        id: "D900",
        node: "P1-N002",
        question: "Answered in the view?",
        chosen: "yes",
        decided: "2026-11-01",
        answeredBy: "view",
      }),
      decision({
        id: "D901",
        node: "P1-N002",
        question: "Answered by a session on the owner's words?",
        chosen: "the wider reading",
        decided: "2026-11-01",
        answeredBy: "session_attached",
        ownerWords: "go with the wider reading",
      }),
    );
    // A decision closed before answeredBy and ownerWords existed: the
    // keys are absent, not null, as on the real file today.
    const legacy = decision({
      id: "D902",
      node: "P1-N002",
      question: "Closed before the fields existed?",
      chosen: "yes",
      decided: "2026-01-01",
    });
    delete (legacy as { answeredBy?: string | null }).answeredBy;
    delete (legacy as { ownerWords?: string | null }).ownerWords;
    state.decisions.push(legacy);
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { res, html } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N002`,
    );
    expect(res.status).toBe(200);

    const viewRow = all(html, "data-decision").find((t) =>
      t.includes("Answered in the view?"),
    )!;
    expect(viewRow).toContain("answered by view");
    expect(viewRow).not.toContain("the owner:");

    const sessionRow = all(html, "data-decision").find((t) =>
      t.includes("owner's words"),
    )!;
    expect(sessionRow).toContain("answered by session_attached");
    expect(sessionRow).toContain("go with the wider reading");

    const legacyRow = all(html, "data-decision").find((t) =>
      t.includes("Closed before the fields existed?"),
    )!;
    expect(legacyRow).not.toContain("answered by");
    expect(legacyRow).not.toContain("the owner:");
  });

  it("shows who answered and the decision closed under approvedBy, with no owner's words (P2-N300, criterion 13)", async () => {
    const state = sampleState();
    state.decisions.push(
      decision({
        id: "D423",
        node: null,
        question: "May the attached assistant close low-risk decisions?",
        chosen: "yes, with the stated exclusions",
        decided: "2026-12-03",
        standing: true,
        answeredBy: "view",
      }),
      decision({
        id: "D910",
        node: "P1-N002",
        question: "A repeat question the owner already answered?",
        default: "acknowledge",
        chosen: "acknowledge",
        decided: "2026-12-14",
        answeredBy: "session_attached",
        approvedBy: "D423",
      }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { res, html } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N002`,
    );
    expect(res.status).toBe(200);

    const row = all(html, "data-decision").find((t) =>
      t.includes("A repeat question the owner already answered?"),
    )!;
    expect(row).toContain("answered by session_attached");
    expect(row).toContain("closed under");
    expect(row).toContain("D423");
    expect(row).not.toContain("the owner:");

    const rawRow = html.slice(
      html.indexOf('data-decision="D910"'),
      html.indexOf("</li>", html.indexOf('data-decision="D910"')),
    );
    expect(rawRow).toContain("data-approved-by");
    expect(rawRow).toContain('href="#D423"');
  });

  it("marks a replaced decision and the one that replaces it, each linking to the other (P2-N129)", async () => {
    const state = sampleState();
    state.decisions.push(
      decision({
        id: "D910",
        node: "P1-N002",
        question: "The old answer, later replaced?",
        chosen: "the old way",
        decided: "2026-11-01",
        replacedBy: "D911",
      }),
      decision({
        id: "D911",
        node: "P1-N002",
        question: "The old answer, later replaced?",
        chosen: "the new way",
        decided: "2026-12-01",
        replaces: "D910",
      }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { res, html } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N002`,
    );
    expect(res.status).toBe(200);

    const oldRow = all(html, "data-decision").find((t) =>
      t.includes("the old way"),
    )!;
    expect(oldRow).toContain("replaced by D911, which governs");

    const newRow = all(html, "data-decision").find((t) =>
      t.includes("the new way"),
    )!;
    expect(newRow).toContain("replaces D910");
    expect(newRow).not.toContain("replaced by");

    expect(html).toContain(`href="#D910"`);
    expect(html).toContain(`id="D911"`);
  });

  it("names an open merge-watch-failed report on the node it completed, beside the commit-check line (P2-N080, C2)", async () => {
    const repo = failedWatchRepo();
    const { html } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N002`,
    );
    const lines = all(html, "data-merge-watch-failed");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("CI");
    const headerEnd = html.indexOf("</header>");
    const sectionAt = html.indexOf("data-merge-watch-failures");
    expect(sectionAt).toBeGreaterThan(headerEnd);
    expect(sectionAt).toBeLessThan(html.indexOf("<main data-node-main"));
  });

  it("carries the rerun-failed-run button on the decision D100 opened, not only on the report (node P2-N234)", async () => {
    const repo = failedWatchRepo();
    const { html } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N002`,
    );
    const decisionRow = all(html, "data-decision").find((t) =>
      t.includes("D100"),
    )!;
    expect(decisionRow).toContain("Rerun run 9");
    const decisionStart = html.indexOf('data-decision="D100"');
    const decisionSection = html.slice(
      decisionStart,
      html.indexOf("</li>", decisionStart),
    );
    expect(decisionSection).toContain(
      `<input type="hidden" name="repository" value="${WATCH_REPO}">`,
    );
  });

  it("shows nothing on a node the failed watch does not name, or once the owner has answered it", async () => {
    const repo = failedWatchRepo();
    const { html: other } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N003`,
    );
    expect(other).not.toContain("data-merge-watch-failures");

    const { html: answered } = await get(
      appOver(failedWatchRepo({ answered: true })),
      `/view/${OWNER}/${REPO}/node/P1-N002`,
    );
    expect(answered).not.toContain("data-merge-watch-failures");
  });

  it("carries the notice control beside an open decision's own form, and none on a closed one (P5-N112)", async () => {
    const { html: open } = await get(
      appOver(sampleRepo()),
      `/view/${OWNER}/${REPO}/node/P1-N003`,
    );
    const openStart = open.indexOf('data-decision="D001"');
    const openRow = open.slice(openStart, open.indexOf("</li>", openStart));
    expect(openRow).toContain('data-decision-notice="D001"');
    expect(openRow).toContain(
      `action="/view/${OWNER}/${REPO}/decision/D001/notice"`,
    );

    const { html: closed } = await get(
      appOver(sampleRepo()),
      `/view/${OWNER}/${REPO}/node/P1-N002`,
    );
    const closedStart = closed.indexOf('data-decision="RU-001"');
    const closedRow = closed.slice(
      closedStart,
      closed.indexOf("</li>", closedStart),
    );
    expect(closedRow).not.toContain("data-decision-notice");
  });

  it("links every review round, newest first, on the verified node's page and on its check node's own (P6-N052, criterion 8)", async () => {
    const state = sampleState();
    state.nodes.push(
      node({
        id: "P1-N900",
        title: "A reworked part",
        stage: "verifying",
        parent: "P1-N001",
      }),
      node({
        id: "P1-N901",
        title: "Verification of A reworked part",
        kind: "check",
        stage: "specified",
        parent: "P1-N900",
        outcome: "P1-N900 is verified against its outcome.",
      }),
    );
    state.tasks.push(
      task({
        id: "T900",
        node: "P1-N901",
        step: "verify",
        status: "blocked",
        closed: "2026-10-29T10:00:00Z",
      }),
      task({
        id: "T901",
        node: "P1-N901",
        step: "verify",
        status: "closed",
        closed: "2026-10-30T10:00:00Z",
      }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));

    const { html: parentHtml } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N900`,
    );
    const rounds = all(parentHtml, "data-review-round");
    expect(rounds).toEqual([
      expect.stringContaining("round 2"),
      expect.stringContaining("round 1"),
    ]);
    expect(rounds[0]).toContain("T901");
    expect(rounds[0]).toContain("closed");
    expect(rounds[0]).toContain("2026-10-30");
    expect(rounds[1]).toContain("T900");
    expect(rounds[1]).toContain("blocked");
    expect(parentHtml).toContain(
      `/blob/${SHA_A}/orchestration/reviews/P1-N900/2-T901.md`,
    );
    expect(parentHtml).toContain(
      `/blob/${SHA_A}/orchestration/reviews/P1-N900/1-T900.md`,
    );

    const { html: checkHtml } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N901`,
    );
    expect(all(checkHtml, "data-review-round")).toHaveLength(2);
    expect(checkHtml).toContain(
      `/blob/${SHA_A}/orchestration/reviews/P1-N900/2-T901.md`,
    );
  });

  it("shows no review round for a check node that has not been verified yet", async () => {
    const { html } = await get(
      appOver(sampleRepo()),
      `/view/${OWNER}/${REPO}/node/P1-N003`,
    );
    expect(html).toContain("No review round yet.");
    expect(all(html, "data-review-round")).toEqual([]);
  });
});

describe("the task page", () => {
  it("shows the task's fields and notes, escaped, with its node linked", async () => {
    const { res, html } = await get(
      appOver(sampleRepo()),
      `/view/${OWNER}/${REPO}/task/T003`,
    );
    expect(res.status).toBe(200);
    expect(attributeText(html, "data-task-id")).toBe("T003");
    const field = (name: string): string => fieldText(html, name);
    expect(field("node")).toBe("The part that is done P1-N002");
    expect(field("step")).toBe("verify");
    expect(field("role")).toBe("reviewer");
    expect(field("tokens")).toBe("not recorded");
    expect(html).toContain(`/commit/abc1234`);
    const notes = html.slice(html.indexOf("data-notes"));
    expect(notes).toContain("&lt;tags&gt; &amp; ampersands");
    expect(textOf(notes)).toContain("A long\nnote with <tags> & ampersands.");
  });

  it("answers 404 for a task the state file lacks", async () => {
    const { res } = await get(
      appOver(sampleRepo()),
      `/view/${OWNER}/${REPO}/task/T999`,
    );
    expect(res.status).toBe(404);
  });

  it("carries its own notice control (P5-N112)", async () => {
    const { html } = await get(
      appOver(sampleRepo()),
      `/view/${OWNER}/${REPO}/task/T003`,
    );
    expect(html).toContain('data-task-notice="T003"');
    expect(html).toContain(`action="/view/${OWNER}/${REPO}/task/T003/notice"`);
  });

  it("links the session field when it names a Claude session (X7)", async () => {
    const { html } = await get(
      appOver(sampleRepo()),
      `/view/${OWNER}/${REPO}/task/T001`,
    );
    expect(fieldText(html, "session")).toBe("session_01BoUauR49MCSqFvb32nEK2Q");
    expect(html).toContain(
      'href="https://claude.ai/code/session_01BoUauR49MCSqFvb32nEK2Q"',
    );
  });

  it("shows a task's session as plain text when it does not name a Claude session, and 'none' when absent", async () => {
    const state = sampleState();
    state.tasks.find((t) => t.id === "T001")!.session = "a design session";
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const { html } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/task/T001`,
    );
    expect(fieldText(html, "session")).toBe("a design session");
    expect(html).not.toContain('href="https://claude.ai/code/');
    expect(
      fieldText(
        (await get(appOver(repo), `/view/${OWNER}/${REPO}/task/T003`)).html,
        "session",
      ),
    ).toBe("none");
  });

  it("links a session recorded as a full URL, with or without its scheme, by its session_… identifier", async () => {
    const state = sampleState();
    state.tasks.find((t) => t.id === "T001")!.session =
      "https://claude.ai/code/session_015Vm2MrGZk2bHMHKEmVeUDv";
    state.tasks.find((t) => t.id === "T003")!.session =
      "claude.ai/code/session_015Vm2MsAfpu5VxbcgE5Xpdq";
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const t001 = await get(appOver(repo), `/view/${OWNER}/${REPO}/task/T001`);
    expect(t001.html).toContain(
      'href="https://claude.ai/code/session_015Vm2MrGZk2bHMHKEmVeUDv"',
    );
    const t003 = await get(appOver(repo), `/view/${OWNER}/${REPO}/task/T003`);
    expect(t003.html).toContain(
      'href="https://claude.ai/code/session_015Vm2MsAfpu5VxbcgE5Xpdq"',
    );
  });

  it("shows a task's summary with its line breaks and backtick code style, on its own page and on its node's page (P2-N077)", async () => {
    const state = sampleState();
    state.tasks.find((t) => t.id === "T001")!.summary =
      "Landed the first part.\n\nRan `npm test`.";
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    const task = await get(appOver(repo), `/view/${OWNER}/${REPO}/task/T001`);
    expect(attributeText(task.html, "data-summary")).toBe(
      "Landed the first part.\n\nRan npm test.",
    );
    expect(task.html).toContain("<code>npm test</code>");
    const node = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}/node/P1-N002`,
    );
    expect(node.html).toContain("<code>npm test</code>");
    expect(node.html).toContain("Landed the first part.\n\nRan");
  });
});

describe("the project select, with one project (node P5-N048, criteria 1-2)", () => {
  it("shows the select on the tree, node and task pages, the one project selected", async () => {
    const repo = sampleRepo();
    const app = appOver(repo);
    const tree = await get(app, `/view/${OWNER}/${REPO}`);
    const node = await get(app, `/view/${OWNER}/${REPO}/node/P1-N001`);
    const task = await get(app, `/view/${OWNER}/${REPO}/task/T001`);
    for (const { html } of [tree, node, task]) {
      expect(html).toContain('<form method="get" action="/view/go"');
      expect(html).toContain(
        `<option value="${OWNER}/${REPO}" selected>${OWNER}/${REPO}</option>`,
      );
      expect(html).toContain('<button type="submit">Go</button>');
    }
  });

  it("is a plain form with no script needed: a select and a submit button, nothing else required to use it", async () => {
    const { html } = await get(appOver(sampleRepo()), `/view/${OWNER}/${REPO}`);
    const form = html.slice(
      html.indexOf('<form method="get" action="/view/go"'),
      html.indexOf("</form>", html.indexOf('action="/view/go"')) +
        "</form>".length,
    );
    expect(form).toContain("<select");
    expect(form).toContain('<button type="submit">');
    expect(form).not.toContain("onchange");
  });
});

describe("over the coordinating repository's state file at d4cbb7e", () => {
  it("renders the tree with 57 nodes, one gated node, no open decision, and no violation", async () => {
    const { res, html } = await get(
      appOver(repositoryd4cbb7e()),
      `/view/${OWNER}/${REPO}`,
    );
    expect(res.status).toBe(200);
    expect(attributeText(html, "data-sha")).toBe(COMMIT_D4CBB7E);
    expect(
      all(html.slice(html.indexOf("data-tree")), "data-node-id"),
    ).toHaveLength(57);
    expect(html).toContain('data-count-owner="1"');
    expect(html).not.toContain("data-open-decision");
    // This fixture predates plan lines (P5-N099): its three lines (P1,
    // P2, P3) have no entry yet, each a warning under invariant 17,
    // never a violation.
    expect(all(html, "data-problem")).toEqual([
      expect.stringContaining("warning, invariant 17, P1:"),
      expect.stringContaining("warning, invariant 17, P2:"),
      expect.stringContaining("warning, invariant 17, P3:"),
    ]);
  });

  it("renders the node page of P2-N021 and the task page of T094", async () => {
    const app = appOver(repositoryd4cbb7e());
    const node = await get(app, `/view/${OWNER}/${REPO}/node/P2-N021`);
    expect(node.res.status).toBe(200);
    expect(attributeText(node.html, "data-crumbs")).toContain(
      "Owner questions and the plan view",
    );
    expect(all(node.html, "data-task").join(" ")).toContain("T094");
    const task = await get(app, `/view/${OWNER}/${REPO}/task/T094`);
    expect(task.res.status).toBe(200);
    expect(task.html).toContain("/pull/18");
  });
});

describe("check nodes in the view", () => {
  function withChecks(): FakeRepository {
    const state = sampleState();
    // P1-N004 is verifying with an idle check node; P1-N006 is
    // verifying with a failed one; P1-N007's check node is in flight.
    state.tasks = state.tasks.filter((t) => t.id !== "T002");
    for (const id of ["P1-N004", "P1-N006", "P1-N007"]) {
      const n = state.nodes.find((x) => x.id === id)!;
      n.stage = "verifying";
      n.hold = null;
    }
    state.nodes.push(
      node({
        id: "P1-N010",
        kind: "check",
        title: "Verification of the flight",
        stage: "specified",
        parent: "P1-N004",
      }),
      node({
        id: "P1-N011",
        kind: "check",
        title: "Verification of the ready part",
        stage: "specified",
        parent: "P1-N006",
        hold: { kind: "blocked", reason: "T009: no tests" },
      }),
      node({
        id: "P1-N012",
        kind: "check",
        title: "Verification of the blocked part",
        stage: "specified",
        parent: "P1-N007",
      }),
    );
    state.tasks.push(
      task({
        id: "T009",
        node: "P1-N012",
        step: "verify",
        status: "open",
        closed: null,
        summary: null,
      }),
    );
    const repo = new FakeRepository();
    repo.heads.set("main", SHA_A);
    repo.setFile(SHA_A, "orchestration/state.json", stateJson(state));
    return repo;
  }

  it("hides an idle check node, shows a failed and an in-flight one under their node, and counts work nodes only in band 1's chips", async () => {
    // Node P5-N063 (C1) dropped the page's "done of total" count with
    // no replacement yet (band 2, the progress strip, is P5-N064's,
    // C4, D439): what this used to assert about check nodes not
    // counting toward it is retired until then (D451, RU-014 by
    // analogy). Band 1's "running" chip still counts work nodes only,
    // asserted below.
    const { html } = await get(
      appOver(withChecks()),
      `/view/${OWNER}/${REPO}?open=all`,
    );
    // An idle check node is hidden from the tree, though it offers
    // `verify` and so is ready (section 1): it has no row of its own
    // there, only in "Ready".
    const tree = html.slice(html.indexOf("data-tree"));
    expect(tree).not.toContain('data-node="P1-N010"');
    expect(html).toContain('data-node="P1-N011"');
    expect(html).toContain('data-node="P1-N012"');
    expect(attributeText(html, "data-count-flight")).toBe("0 running");
    const failed = tree.slice(tree.indexOf('data-node="P1-N011"'));
    // The hold's reason is the node panel's, not the row's, since
    // node P5-N063 (C1): the row carries no text besides its
    // identifier and a decision count.
    expect(textOf(failed.slice(0, failed.indexOf("</li>")))).not.toContain(
      "blocked: T009: no tests",
    );
  });

  it("lists a node's check nodes on its page, and shows a check node's own page", async () => {
    const app = appOver(withChecks());
    const parent = await get(app, `/view/${OWNER}/${REPO}/node/P1-N004`);
    expect(fieldText(parent.html, "children")).toContain("none");
    expect(fieldText(parent.html, "checks")).toContain(
      "Verification of the flight",
    );
    expect(attributeText(parent.html, "data-stage")).toBe("verifying");
    const check = await get(app, `/view/${OWNER}/${REPO}/node/P1-N010`);
    expect(check.res.status).toBe(200);
    expect(attributeText(check.html, "data-title")).toContain("check");
    expect(attributeText(check.html, "data-crumbs")).toBe(
      "Plan › The first line of work › The part in flight",
    );
  });

  it("shows a decision on a hidden check node under the node it verifies, as a count, never its question (P4-N050; node P5-N063, C1, criterion 6)", async () => {
    const repo = withChecks();
    const sha = repo.heads.get("main")!;
    const state = JSON.parse(
      repo.files.get(sha)!.get("orchestration/state.json")!,
    ) as State;
    state.decisions.push(
      decision({
        id: "D900",
        node: "P1-N010",
        question: "Does this meet the bar?",
        default: "yes",
      }),
    );
    repo.setFile(sha, "orchestration/state.json", stateJson(state));

    const { html } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}?open=all`,
    );
    // The hidden check node still has no row of its own.
    expect(html).not.toContain('data-node="P1-N010"');
    const tree = html.slice(html.indexOf("data-tree"));
    const row = tree.slice(
      tree.indexOf('data-node="P1-N004"'),
      tree.indexOf("</li>", tree.indexOf('data-node="P1-N004"')),
    );
    // The row it shows under carries a count, nothing inherited from
    // D900 beyond that.
    expect(row).toContain('data-decisions-of="P1-N004">1<');
    expect(row).not.toContain("data-open-decision");
    expect(row).not.toContain("Does this meet the bar?");
  });

  it("carries the hidden check node's id and the decision on it in a search index outside the tree, resolved to the node it verifies (node P5-N088, criteria 1 and 3)", async () => {
    const repo = withChecks();
    const sha = repo.heads.get("main")!;
    const state = JSON.parse(
      repo.files.get(sha)!.get("orchestration/state.json")!,
    ) as State;
    state.decisions.push(
      decision({
        id: "D900",
        node: "P1-N010",
        question: "Does this meet the bar?",
        default: "yes",
      }),
    );
    repo.setFile(sha, "orchestration/state.json", stateJson(state));

    const { html } = await get(
      appOver(repo),
      `/view/${OWNER}/${REPO}?open=all`,
    );
    const treeEnd = html.indexOf("</ul>", html.indexOf("data-tree"));
    const indexMatch = /data-search-index="([^"]*)"/.exec(html);
    expect(indexMatch).not.toBeNull();
    // Outside `[data-tree]`'s own closing `</ul>`: the index is never
    // inside the tree (node P5-N063, C1, criterion 6, still binding).
    expect(indexMatch!.index).toBeGreaterThan(treeEnd);
    const decoded = indexMatch![1]!
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&");
    const index = JSON.parse(decoded) as {
      decisions: { id: string; node: string; text?: string }[];
      checks: { id: string; node: string }[];
    };
    expect(index.checks).toContainEqual({ id: "P1-N010", node: "P1-N004" });
    expect(index.decisions).toContainEqual({
      id: "D900",
      node: "P1-N004",
      text: "Does this meet the bar?",
    });
  });
});
