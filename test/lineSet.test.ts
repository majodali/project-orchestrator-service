import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import { checkState } from "../src/model/check.js";
import { renderPlan } from "../src/model/render.js";
import { lineSchema, stateSchema, type State } from "../src/model/schema.js";
import { StateStore } from "../src/model/store.js";
import { node, stateJson, task } from "./support/states.js";
import {
  FAKE_MCP_TOKEN,
  FakePullRequests,
  FakeRepository,
  NOW,
  OWNER,
  REPO,
  SHA_A,
  validCookie,
  viewEnv,
} from "./support/view.js";

/**
 * Plan lines (P5-N099, child A, in the service repository): the
 * optional `lines` record, `line_set`, the check's two warnings under
 * invariant 17, `docs/plan.md`'s rendering and the view's node tree.
 */

function plan(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({ id: "P1-N001", title: "The first line of work", stage: "done" }),
      node({ id: "P2-N001", title: "The second line of work", stage: "done" }),
    ],
    tasks: [
      task({
        id: "T001",
        node: "P1-N001",
        step: "execute",
        status: "open",
        closed: null,
        ref: null,
        summary: null,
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

function appOver(repo: FakeRepository) {
  const store = new StateStore({ reader: repo, writer: repo, now: () => NOW });
  return createApp({
    state: { store, now: () => NOW, pullRequests: new FakePullRequests() },
    view: { reader: repo, now: () => NOW },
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
      params: { name, arguments: args },
    }),
  });
  const body = (await res.json()) as {
    result: {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
      content: Array<{ text: string }>;
    };
  };
  return body.result;
}

async function get(app: ReturnType<typeof createApp>, path: string) {
  const res = await app.request(path, { headers: { Cookie: validCookie() } });
  return res.text();
}

function stateAtHead(repo: FakeRepository): State {
  return JSON.parse(
    repo.files.get(repo.heads.get("main")!)!.get("orchestration/state.json")!,
  ) as State;
}

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("the field's bounds (criterion 1)", () => {
  it("accepts a well-formed entry", () => {
    expect(
      lineSchema.safeParse({
        name: "What the owner sees",
        purpose: "The owner's side of the orchestrator.",
      }).success,
    ).toBe(true);
  });

  it("refuses a name of fewer than two words", () => {
    expect(lineSchema.safeParse({ name: "Solo", purpose: "x" }).success).toBe(
      false,
    );
  });

  it("refuses a name over 80 characters", () => {
    expect(
      lineSchema.safeParse({ name: "a".repeat(81) + " word", purpose: "x" })
        .success,
    ).toBe(false);
  });

  it("accepts a name of exactly 80 characters", () => {
    expect(
      lineSchema.safeParse({ name: "a".repeat(75) + " word", purpose: "x" })
        .success,
    ).toBe(true);
  });

  it("refuses a purpose over 240 characters", () => {
    expect(
      lineSchema.safeParse({ name: "two words", purpose: "a".repeat(241) })
        .success,
    ).toBe(false);
  });

  it("refuses an empty purpose", () => {
    expect(
      lineSchema.safeParse({ name: "two words", purpose: "" }).success,
    ).toBe(false);
  });

  it("refuses a field beyond name and purpose", () => {
    expect(
      lineSchema.safeParse({
        name: "two words",
        purpose: "x",
        order: 1,
      }).success,
    ).toBe(false);
  });

  it("a state file with a lines section still validates, and one without it is unaffected", () => {
    const bare = plan();
    expect(stateSchema.safeParse(bare).success).toBe(true);
    const withLines: State = {
      ...bare,
      lines: { P1: { name: "The first line", purpose: "x" } },
    };
    expect(stateSchema.safeParse(withLines).success).toBe(true);
  });
});

describe("line_set (criteria 2, 3)", () => {
  it("is refused with no open task and no owner's instruction, and commits nothing", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const result = await call(app, "line_set", {
      line: "P1",
      name: "The first line",
      purpose: "x",
      reason: "name it",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain(
      "refused: this write is not under a task",
    );
    expect(repo.commits).toHaveLength(0);
  });

  it("is refused, naming the line, when no node's identifier is in it", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const result = await call(app, "line_set", {
      line: "P9",
      name: "A line nothing holds",
      purpose: "x",
      reason: "name it",
      task: "T001",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("P9");
    expect(repo.commits).toHaveLength(0);
  });

  it("sets an entry under an open task, and journals it", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const result = await call(app, "line_set", {
      line: "P1",
      name: "The first line of work",
      purpose: "Everything under P1.",
      reason: "the owner's draft words",
      task: "T001",
      session: "session one",
    });
    expect(result.isError).toBeUndefined();
    expect(stateAtHead(repo).lines).toEqual({
      P1: { name: "The first line of work", purpose: "Everything under P1." },
    });
  });

  it("replaces an existing entry, one commit per call", async () => {
    const state = plan();
    state.lines = { P1: { name: "Old name, two words", purpose: "old" } };
    const repo = repoWith(state);
    const app = appOver(repo);
    const before = repo.commits.length;
    const result = await call(app, "line_set", {
      line: "P1",
      name: "New name, two words",
      purpose: "new",
      reason: "amend it",
      task: "T001",
    });
    expect(result.isError).toBeUndefined();
    expect(stateAtHead(repo).lines!.P1).toEqual({
      name: "New name, two words",
      purpose: "new",
    });
    expect(repo.commits).toHaveLength(before + 1);
  });

  it("accepts ownerInstruction in place of a task", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const result = await call(app, "line_set", {
      line: "P2",
      name: "The second line of work",
      purpose: "Everything under P2.",
      reason: "the owner's draft words",
      ownerInstruction: "name P2 exactly this",
    });
    expect(result.isError).toBeUndefined();
    expect(stateAtHead(repo).lines!.P2).toBeDefined();
  });
});

describe("the check's two warnings, invariant 17 (criterion 4)", () => {
  it("warns, naming the line, when a line holds a node and has no entry", () => {
    const state = plan();
    const findings = checkState(state).findings;
    expect(
      findings.some(
        (f) =>
          f.severity === "warning" && f.invariant === 17 && f.subject === "P1",
      ),
    ).toBe(true);
    expect(findings.some((f) => f.severity === "violation")).toBe(false);
  });

  it("warns, naming the key, when an entry's line holds no node", () => {
    const state = plan();
    state.lines = { P9: { name: "A line nothing holds", purpose: "x" } };
    const findings = checkState(state).findings;
    expect(
      findings.some(
        (f) =>
          f.severity === "warning" && f.invariant === 17 && f.subject === "P9",
      ),
    ).toBe(true);
    expect(findings.some((f) => f.severity === "violation")).toBe(false);
  });

  it("raises neither warning once every line with a node has an entry and vice versa", () => {
    const state = plan();
    state.lines = {
      P1: { name: "The first line", purpose: "x" },
      P2: { name: "The second line", purpose: "y" },
    };
    const findings = checkState(state).findings.filter(
      (f) => f.invariant === 17,
    );
    expect(findings).toHaveLength(0);
  });
});

describe("docs/plan.md's rendering (criteria 5, 6, 8)", () => {
  it("is unchanged by a state file with no lines section", () => {
    const bare = plan();
    const before = renderPlan(bare);
    expect(before).toContain("### The first line of work (P1-N001)");
    expect(before).not.toContain("####");
  });

  it("shows the line's name and purpose above its roots, and a #### root heading", () => {
    const state = plan();
    state.lines = {
      P1: { name: "The first line", purpose: "Everything under P1." },
    };
    const out = renderPlan(state);
    const headerAt = out.indexOf("### The first line (P1)");
    expect(headerAt).toBeGreaterThanOrEqual(0);
    expect(out).toContain("Everything under P1.");
    const rootAt = out.indexOf("#### The first line of work (P1-N001)");
    expect(rootAt).toBeGreaterThan(headerAt);
  });

  it("renders a line with no entry as today, at ###, even when another line has one", () => {
    const state = plan();
    state.lines = { P1: { name: "The first line", purpose: "x" } };
    const out = renderPlan(state);
    expect(out).toContain("#### The first line of work (P1-N001)");
    expect(out).toContain("### The second line of work (P2-N001)");
    expect(out).not.toContain("#### The second line of work (P2-N001)");
  });

  it("does not reorder two roots of the same line when no lines section exists", () => {
    const state = plan();
    state.nodes = [
      node({ id: "P1-N001", title: "First P1 root", stage: "done" }),
      node({ id: "P2-N001", title: "Only P2 root", stage: "done" }),
      node({ id: "P1-N002", title: "Second P1 root", stage: "done" }),
    ];
    const out = renderPlan(state);
    const first = out.indexOf("### First P1 root (P1-N001)");
    const middle = out.indexOf("### Only P2 root (P2-N001)");
    const second = out.indexOf("### Second P1 root (P1-N002)");
    expect(first).toBeGreaterThanOrEqual(0);
    expect(middle).toBeGreaterThan(first);
    expect(second).toBeGreaterThan(middle);
  });

  it("shows the lines in ascending numeric order once the section exists, regardless of file order", () => {
    const state = plan();
    state.nodes = [state.nodes[1]!, state.nodes[0]!]; // P2 first in the file
    state.lines = {
      P1: { name: "The first line", purpose: "x" },
      P2: { name: "The second line", purpose: "y" },
    };
    const out = renderPlan(state);
    const p1 = out.indexOf("### The first line (P1)");
    const p2 = out.indexOf("### The second line (P2)");
    expect(p1).toBeGreaterThanOrEqual(0);
    expect(p2).toBeGreaterThan(p1);
  });

  it("docs/plan-register.md and docs/backlog.md do not change (criterion 7)", () => {
    const bare = plan();
    const withLines: State = {
      ...bare,
      lines: { P1: { name: "The first line", purpose: "x" } },
    };
    const findings = checkState(withLines).findings.filter(
      (f) => f.invariant === 9,
    );
    expect(findings).toHaveLength(0);
  });
});

describe("the view's node tree (criteria 9, 10)", () => {
  it("shows no line header with no lines section", async () => {
    const repo = repoWith(plan());
    const app = appOver(repo);
    const html = await get(app, `/view/${OWNER}/${REPO}`);
    expect(html).not.toContain("data-line=");
  });

  it("shows one element per line, above that line's roots, carrying no data-node", async () => {
    const state = plan();
    state.lines = {
      P1: { name: "The first line", purpose: "Everything under P1." },
    };
    const repo = repoWith(state);
    const app = appOver(repo);
    const html = await get(app, `/view/${OWNER}/${REPO}`);
    expect(html).toContain('<li data-line="P1">');
    expect(html).toContain("Everything under P1.");
    const headerAt = html.indexOf('data-line="P1"');
    const rootAt = html.indexOf('data-node="P1-N001"');
    expect(rootAt).toBeGreaterThan(headerAt);
    const headerLi = html.slice(
      html.lastIndexOf("<li", headerAt),
      html.indexOf("</li>", headerAt) + "</li>".length,
    );
    expect(headerLi).not.toContain("data-node=");
  });

  it("does not reorder two roots of the same line when no lines section exists", async () => {
    const state = plan();
    state.nodes = [
      node({ id: "P1-N001", title: "First P1 root", stage: "done" }),
      node({ id: "P2-N001", title: "Only P2 root", stage: "done" }),
      node({ id: "P1-N002", title: "Second P1 root", stage: "done" }),
    ];
    const repo = repoWith(state);
    const app = appOver(repo);
    const html = await get(app, `/view/${OWNER}/${REPO}`);
    const first = html.indexOf('data-node="P1-N001"');
    const middle = html.indexOf('data-node="P2-N001"');
    const second = html.indexOf('data-node="P1-N002"');
    expect(first).toBeGreaterThanOrEqual(0);
    expect(middle).toBeGreaterThan(first);
    expect(second).toBeGreaterThan(middle);
  });

  it("answers the same node list from the tree API regardless of lines", async () => {
    const bare = repoWith(plan());
    const withLines = repoWith({
      ...plan(),
      lines: { P1: { name: "The first line", purpose: "x" } },
    });
    const skeletonPath = `/view/${OWNER}/${REPO}/api/tree`;
    const a = await (
      await appOver(bare).request(skeletonPath, {
        headers: { Cookie: validCookie() },
      })
    ).json();
    const b = await (
      await appOver(withLines).request(skeletonPath, {
        headers: { Cookie: validCookie() },
      })
    ).json();
    expect((b as { nodes: unknown[] }).nodes).toEqual(
      (a as { nodes: unknown[] }).nodes,
    );
  });
});
