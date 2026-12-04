/**
 * A hand-run check of the children's bar (node P5-N065, C3, "The
 * children's progress on a parent row") — the same pattern
 * `gutterMarkCheck.ts` and `landingRowCheck.ts` use, and for the same
 * reason: a segment's computed width is not something vitest's fakes
 * render.
 *
 *   npx tsx src/view/preview/childrenBarCheck.ts
 *
 * It serves a hand-built fixture with three parents of different
 * shapes — a flat parent with five children of five different marks,
 * a deep parent whose one child is itself the parent of three (the
 * specification's own example of why the bar counts descendants, not
 * children), and a mixed parent with an uneven split — and checks, in
 * one browser session:
 *
 *   1. each segment's rendered width is proportional to its mark's
 *      count over the parent's descendants, for all three shapes;
 *   2. the flat parent, folded by default (none of its children is
 *      `gated`, so nothing below it needs the owner), still carries
 *      its bar with non-zero rendered width;
 *   3. the six segments sit in `GUTTER_MARK_ORDER`'s fixed order,
 *      regardless of shape, and the bar's accessible name gives the
 *      six counts in words.
 *
 * Exits non-zero naming the first check that failed; prints each
 * check's result otherwise.
 */

import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { createServer } from "node:net";

import { serve } from "@hono/node-server";

import { createApp } from "../../httpApp.js";
import type { State } from "../../model/schema.js";
import type {
  CommitReader,
  ResolvedCommit,
} from "../../planRegister/registerFetcher.js";
import { GithubFetchError } from "../../planRegister/registerFetcher.js";
import { signViewCookie, VIEW_COOKIE_NAME } from "../viewAuth.js";

const VIEW_TOKEN = "preview-children-bar-check-token";

class InMemoryRepo implements CommitReader {
  readonly owner = "majodali";
  readonly repo = "project-orchestrator";
  readonly heads = new Map<string, string>();
  readonly files = new Map<string, Map<string, string>>();

  setFile(sha: string, path: string, content: string): void {
    const atSha = this.files.get(sha) ?? new Map<string, string>();
    atSha.set(path, content);
    this.files.set(sha, atSha);
  }

  async resolveRef(ref?: string): Promise<ResolvedCommit> {
    const name = ref ?? "main";
    const sha = this.heads.get(name);
    if (sha === undefined) {
      throw new GithubFetchError(`could not resolve ref ${name}`, 422, "none");
    }
    return { ref: name, sha };
  }

  async readFileAtSha(sha: string, path: string): Promise<string> {
    const content = this.files.get(sha)?.get(path);
    if (content === undefined) {
      throw new GithubFetchError(`no ${path} at ${sha}`, 404, "Not Found");
    }
    return content;
  }
}

/** One node, otherwise plain: a root unless `parent` names one. */
function plainNode(
  id: string,
  title: string,
  overrides: Partial<State["nodes"][number]>,
): State["nodes"][number] {
  return {
    id,
    kind: "work",
    title,
    outcome: `${title} exists and works.`,
    stage: "specified",
    parent: null,
    repository: null,
    nextStep: "execute",
    after: [],
    hold: null,
    start: "auto",
    docs: { plan: null, spec: null },
    done: null,
    note: null,
    ...overrides,
  };
}

/** Three parents of different shapes, none of them, nor any
 * descendant, `gated`: every one stays folded by `renderTreePage`'s
 * default unfold (nothing below needs the owner), so the folded-row
 * check (criterion 2) needs no `?open=` of its own.
 *
 * - P1-N001, flat: five children, one each of five different marks.
 * - P2-N001, deep: one child (itself broken-down, so its own mark is
 *   none) that is the parent of three done grandchildren — the
 *   specification's own example of a child that is itself the parent
 *   of many.
 * - P3-N001, mixed: four children, an uneven 2/1/1 split.
 */
function fixtureState(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      plainNode("P1-N001", "A flat parent", { stage: "broken-down" }),
      plainNode("P1-N002", "A finished child", {
        stage: "done",
        parent: "P1-N001",
        done: "2026-10-01",
      }),
      plainNode("P1-N003", "A ready child", { parent: "P1-N001" }),
      plainNode("P1-N004", "An in-flight child", {
        stage: "executing",
        parent: "P1-N001",
      }),
      plainNode("P1-N005", "A blocked child", {
        parent: "P1-N001",
        hold: { kind: "blocked", reason: "no credential" },
      }),
      plainNode("P1-N006", "A child waiting on its in-flight sibling", {
        parent: "P1-N001",
        after: ["P1-N004"],
      }),

      plainNode("P2-N001", "A deep parent", { stage: "broken-down" }),
      plainNode("P2-N002", "A broken-down middle child", {
        stage: "broken-down",
        parent: "P2-N001",
      }),
      plainNode("P2-N003", "A finished grandchild", {
        stage: "done",
        parent: "P2-N002",
        done: "2026-10-01",
      }),
      plainNode("P2-N004", "Another finished grandchild", {
        stage: "done",
        parent: "P2-N002",
        done: "2026-10-01",
      }),
      plainNode("P2-N005", "A third finished grandchild", {
        stage: "done",
        parent: "P2-N002",
        done: "2026-10-01",
      }),

      plainNode("P3-N001", "A mixed parent", { stage: "broken-down" }),
      plainNode("P3-N002", "An in-flight child", {
        stage: "executing",
        parent: "P3-N001",
      }),
      plainNode("P3-N003", "A blocked child", {
        parent: "P3-N001",
        hold: { kind: "blocked", reason: "no credential" },
      }),
      plainNode("P3-N004", "A waiting child", {
        parent: "P3-N001",
        after: ["P3-N002"],
      }),
      plainNode("P3-N005", "Another waiting child", {
        parent: "P3-N001",
        after: ["P3-N002"],
      }),
    ],
    tasks: [
      {
        id: "T900",
        node: "P1-N004",
        step: "execute",
        status: "open",
        role: "implementer",
        model: null,
        session: null,
        tokens: { in: null, out: null },
        opened: "2026-12-01T00:00:00Z",
        closed: null,
        base: null,
        ref: null,
        pr: null,
        summary: null,
        notes: null,
      },
      {
        id: "T901",
        node: "P3-N002",
        step: "execute",
        status: "open",
        role: "implementer",
        model: null,
        session: null,
        tokens: { in: null, out: null },
        opened: "2026-12-01T00:00:00Z",
        closed: null,
        base: null,
        ref: null,
        pr: null,
        summary: null,
        notes: null,
      },
    ],
    decisions: [],
  };
}

function stateJson(state: State): string {
  return JSON.stringify(state, null, 2) + "\n";
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        typeof address === "object" && address !== null
          ? resolve(address.port)
          : reject(new Error("no port")),
      );
    });
  });
}

interface Chromium {
  launch(options?: { args?: string[] }): Promise<Browser>;
}
interface Browser {
  newContext(options: object): Promise<BrowserContext>;
  close(): Promise<void>;
}
interface BrowserContext {
  newPage(): Promise<Page>;
  addCookies(cookies: object[]): Promise<void>;
  close(): Promise<void>;
}
interface Page {
  goto(url: string): Promise<{ status(): number } | null>;
  evaluate<T, A = undefined>(fn: (arg: A) => T, arg?: A): Promise<T>;
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
}

interface FakeElement {
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  getBoundingClientRect(): { width: number };
  querySelector(selector: string): FakeElement | null;
  querySelectorAll(selector: string): ArrayLike<FakeElement>;
}

declare const document: {
  querySelector(selector: string): FakeElement | null;
};

let failed = false;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) {
    console.log(`PASS — ${name}${detail ? `: ${detail}` : ""}`);
  } else {
    failed = true;
    console.error(`FAIL — ${name}${detail ? `: ${detail}` : ""}`);
  }
}

interface BarInfo {
  label: string;
  marks: string[];
  widths: number[];
  barWidth: number;
  open: boolean;
}

/** The bar on a node's own row, or null when the row carries none. */
async function barInfo(page: Page, nodeId: string): Promise<BarInfo | null> {
  return page.evaluate((id: string) => {
    const li = document.querySelector('li[data-node="' + id + '"]');
    if (!li) return null;
    const bar = li.querySelector("[data-bar]");
    if (!bar) return null;
    const segs = bar.querySelectorAll("[data-seg]");
    const marks: string[] = [];
    const widths: number[] = [];
    for (let i = 0; i < segs.length; i++) {
      marks.push(segs[i]!.getAttribute("data-seg") ?? "");
      widths.push(segs[i]!.getBoundingClientRect().width);
    }
    const details = li.querySelector("details");
    return {
      label: bar.getAttribute("aria-label") ?? "",
      marks,
      widths,
      barWidth: bar.getBoundingClientRect().width,
      open: !!details && details.hasAttribute("open"),
    };
  }, nodeId);
}

const GUTTER_MARK_ORDER = [
  "needs you",
  "blocked",
  "running",
  "ready",
  "waiting",
  "done",
];

/** Asserts the segment widths' ratios match the expected counts'
 * ratios, within a tolerance that absorbs sub-pixel rounding. */
function widthsProportionalTo(
  widths: number[],
  counts: number[],
  barWidth: number,
): boolean {
  const total = counts.reduce((a, b) => a + b, 0);
  return widths.every((w, i) => {
    const expected = total > 0 ? (counts[i]! / total) * barWidth : 0;
    return Math.abs(w - expected) <= 1.5;
  });
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = "majodali/project-orchestrator";
  delete process.env.MCP_AUTH_TOKEN;

  const repo = new InMemoryRepo();
  const sha = createHash("sha1").update("children-bar-check").digest("hex");
  repo.setFile(sha, "orchestration/state.json", stateJson(fixtureState()));
  repo.heads.set("main", sha);

  const app = createApp({ view: { reader: repo } });
  const port = await freePort();
  const server = serve({ fetch: app.fetch, port });
  const base = `http://127.0.0.1:${port}`;

  const require = createRequire(import.meta.url);
  const { chromium } = require("playwright") as { chromium: Chromium };
  const browser = await chromium.launch();
  try {
    const cookieValue = signViewCookie(
      VIEW_TOKEN,
      Math.floor(Date.now() / 1000) + 3600,
    );
    const context = await browser.newContext({
      viewport: { width: 1200, height: 800 },
    });
    await context.addCookies([
      { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
    ]);
    const page = await context.newPage();
    // No `?open=`: the default fold — none of these three parents, nor
    // any descendant, is `gated`, so all three stay folded (criterion
    // 2's own fixture needs nothing more).
    await page.goto(`${base}/view/majodali/project-orchestrator`);
    await page.waitForFunction(
      () => !!document.querySelector('li[data-node="P3-N001"]'),
      undefined,
      { timeout: 5_000 },
    );

    const shapes: Array<{ id: string; label: string; counts: number[] }> = [
      {
        id: "P1-N001",
        label: "a flat parent, five children of five different marks",
        // needs you, blocked, running, ready, waiting, done
        counts: [0, 1, 1, 1, 1, 1],
      },
      {
        id: "P2-N001",
        label: "a deep parent, whose one child is itself the parent of three",
        counts: [0, 0, 0, 0, 0, 3],
      },
      {
        id: "P3-N001",
        label: "a mixed parent, an uneven 2/1/1 split",
        counts: [0, 1, 1, 0, 2, 0],
      },
    ];

    for (const shape of shapes) {
      const info = await barInfo(page, shape.id);
      if (!info) {
        check(`${shape.label} carries a bar`, false, "no [data-bar] found");
        continue;
      }

      // Criterion 3: fixed order, regardless of shape.
      check(
        `${shape.label}: the six segments sit in the fixed order`,
        JSON.stringify(info.marks) === JSON.stringify(GUTTER_MARK_ORDER),
        JSON.stringify(info.marks),
      );

      // Criterion 3: the accessible name gives the counts in words.
      const expectedLabel = GUTTER_MARK_ORDER.map(
        (mark, i) => `${shape.counts[i]} ${mark}`,
      ).join(", ");
      check(
        `${shape.label}: the bar's accessible name gives the six counts`,
        info.label === expectedLabel,
        info.label,
      );

      // Criterion 1: each segment's width is proportional to its
      // mark's count over the descendants.
      check(
        `${shape.label}: each segment's width is proportional to its count`,
        widthsProportionalTo(info.widths, shape.counts, info.barWidth),
        `widths=${JSON.stringify(info.widths)} counts=${JSON.stringify(shape.counts)} barWidth=${info.barWidth}`,
      );

      if (shape.id === "P1-N001") {
        // Criterion 2: folded, yet the bar still carries non-zero width.
        check("the flat parent is folded by default", info.open === false);
        check(
          "a folded parent with descendants still carries its bar, with non-zero width",
          info.barWidth > 0,
          `barWidth=${info.barWidth}`,
        );
      }
    }

    // No descendants, no bar: a leaf carries none.
    const leaf = await barInfo(page, "P1-N002");
    check("a leaf row carries no bar at all", leaf === null);

    await context.close();
  } finally {
    await browser.close();
    server.close();
  }

  if (failed) {
    console.error("\nsome checks failed");
    process.exitCode = 1;
  } else {
    console.log("\nall checks passed");
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : err);
  process.exitCode = 1;
});
