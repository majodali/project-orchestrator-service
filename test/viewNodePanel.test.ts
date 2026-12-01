import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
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

function appOver(repo: FakeRepository) {
  return createApp({ view: { reader: repo, now: () => NOW } });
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
    const { html } = await get(appOver(sampleRepo()), "/view");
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
    const { html: nodePage } = await get(appOver(repo), "/view/node/P1-N003");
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

  it("lists tasks with their model and pull request links", async () => {
    const { html } = await get(appOver(sampleRepo()), panelPath("P1-N002"));
    expect(all(html, "data-task")).toEqual([
      expect.stringContaining("T001"),
      expect.stringContaining("T003"),
    ]);
    expect(html).toContain(
      "https://github.com/majodali/project-orchestrator-service/pull/18",
    );
    expect(all(html, "data-task")[0]).toContain("recorded-model");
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
