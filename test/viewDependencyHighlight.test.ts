import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import type { State } from "../src/model/schema.js";
import { node, stateJson } from "./support/states.js";
import {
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
 * The data the tree carries so the view's script can highlight, on
 * selection, what a node requires and what requires it (node P5-N023,
 * the specification of P5-N003, "The path", X6). Each shown row's
 * `data-after` names the ids, among the shown nodes, this node waits
 * for; the script builds the edges from these and highlights direct
 * and transitive ones in the DOM, so this covers the one part the
 * server renders: the edges themselves, over a named subtree, and
 * that a hidden check node's id is left out.
 */

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

/** A: nothing waits on; B waits on A; C waits on B (so transitively on
 * A); D also waits on A directly; E waits on a hidden check node. */
function subtreeState(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node({
        id: "P9-N001",
        title: "Root of the dependency subtree",
        stage: "broken-down",
      }),
      node({
        id: "P9-N002",
        title: "A, which nothing waits on",
        stage: "specified",
        parent: "P9-N001",
      }),
      node({
        id: "P9-N003",
        title: "B, which waits on A",
        stage: "identified",
        parent: "P9-N001",
        after: ["P9-N002"],
      }),
      node({
        id: "P9-N004",
        title: "C, which waits on B",
        stage: "identified",
        parent: "P9-N001",
        after: ["P9-N003"],
      }),
      node({
        id: "P9-N005",
        title: "D, which also waits on A directly",
        stage: "identified",
        parent: "P9-N001",
        after: ["P9-N002"],
      }),
      node({
        id: "P9-N006",
        title: "A hidden check node",
        kind: "check",
        stage: "identified",
        parent: "P9-N001",
      }),
      node({
        id: "P9-N007",
        title: "E, which waits on the hidden check",
        stage: "identified",
        parent: "P9-N001",
        after: ["P9-N006"],
      }),
    ],
    tasks: [],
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
  return createApp({ view: { reader: repo, now: () => NOW } });
}

/** The `data-after` attribute of the `<li data-node="id">` row, split
 * into ids, or null when the row carries none. */
function afterOf(html: string, id: string): string[] | null {
  const m = new RegExp(`<li data-node="${id}"([^>]*)>`).exec(html);
  if (!m) throw new Error(`no row for ${id}`);
  const attrs = m[1]!;
  const am = /data-after="([^"]*)"/.exec(attrs);
  return am ? am[1]!.split(" ").filter((x) => x !== "") : null;
}

describe("the tree's dependency edges (P5-N023, X6)", () => {
  it("carries each shown node's direct `after` edges, among the shown nodes", async () => {
    const { res, html } = await (async () => {
      const r = await appOver(repoWith(subtreeState())).request(
        `/view/${OWNER}/${REPO}`,
        { headers: { Cookie: validCookie() } },
      );
      return { res: r, html: await r.text() };
    })();
    expect(res.status).toBe(200);
    expect(attributeText(html, "data-sha")).toBe(SHA_A);

    // A: nothing recorded.
    expect(afterOf(html, "P9-N002")).toBeNull();
    // B: direct edge to A.
    expect(afterOf(html, "P9-N003")).toEqual(["P9-N002"]);
    // C: direct edge to B only; the client follows this to reach A
    // transitively, which this server-rendered data does not state.
    expect(afterOf(html, "P9-N004")).toEqual(["P9-N003"]);
    // D: its own direct edge to A, same as B's.
    expect(afterOf(html, "P9-N005")).toEqual(["P9-N002"]);
    // The hidden check node carries no row to highlight.
    expect(html).not.toContain('data-node="P9-N006"');
    // E waited on the hidden check alone, so it carries no edge at
    // all once that id is filtered out.
    expect(afterOf(html, "P9-N007")).toBeNull();
  });
});
