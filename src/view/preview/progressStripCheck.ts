/**
 * A hand-run check of the progress and velocity strip (node P5-N066,
 * C4 of the view's redesign, criteria 1 and 3) — the same pattern
 * `highlightsPanelCheck.ts` uses, and for the same reason: band 2's
 * left and middle are server-rendered with the tree page itself, but
 * the chart's bar heights are easiest to assert from a real DOM.
 *
 *   npx tsx src/view/preview/progressStripCheck.ts
 *
 * Serves a fixture with two plan lines (P1, P2), done nodes at
 * several ages — today, 5 days ago, 13 days ago (the oldest day the
 * 14-day chart carries), 19 days ago (older than the chart's window),
 * and one done with no recorded `done` date — and two tasks, one
 * closed 2 hours ago, one over a day ago. Over one browser session it
 * checks:
 *
 *   1. the done-against-total count and percentage, and the same per
 *      plan line (criterion 1);
 *   2. the chart carries one bar per day of the 14-day window, the
 *      bars' heights in the counts' proportion, and the strip's own
 *      text says a node with no `done` date is not counted
 *      (criterion 3).
 *
 * Criterion 2 (nodes done today and in 7 days, tasks closed in 24
 * hours) is a *count* criterion, not a browser check (the
 * specification's "How a criterion is decided"): it is checked by
 * `test/viewPages.test.ts`'s "the progress and velocity strip"
 * describe block, alongside criteria 1 and 3, over the real rendered
 * HTML; the pure figures themselves (`tasksClosedWithinDays`,
 * `nodesDoneByLine`, `nodesDonePerDay`) are `test/modelCheck.test.ts`'s.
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

const VIEW_TOKEN = "preview-progress-strip-check-token";
const NOW = new Date("2026-12-03T12:00:00Z");

/** The same shape as `test/support/view.ts`'s `FakeRepository`, kept
 * apart from `test/` for the same reason the other preview checks do. */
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

function node(
  id: string,
  stage: "specified" | "done",
  done: string | null,
): State["nodes"][number] {
  return {
    id,
    kind: "work",
    title: `Node ${id}`,
    outcome: `${id} exists and works.`,
    stage,
    parent: null,
    repository: null,
    nextStep: "execute",
    after: [],
    hold: null,
    start: "auto",
    docs: { plan: null, spec: null },
    done,
    note: null,
  };
}

/** Two plan lines, done nodes at several ages relative to `NOW`
 * (2026-12-03T12:00Z): today, 5 and 13 days ago (the oldest day the
 * 14-day chart carries), 19 days ago (older than the chart's window,
 * P2's one done node), and one done with no `done` date at all — so
 * the done-against-total count (3) differs from what the chart sums
 * (3: today, 5 and 13 days ago only; P2's 19-day-old node falls
 * outside the chart's window). */
function fixtureState(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      node("P1-N001", "done", "2026-12-03"),
      node("P1-N002", "done", "2026-11-28"),
      node("P1-N003", "done", "2026-11-20"),
      node("P1-N004", "done", null),
      node("P1-N005", "specified", null),
      node("P2-N001", "done", "2026-11-14"),
      node("P2-N002", "specified", null),
    ],
    tasks: [
      {
        id: "T001",
        node: "P1-N001",
        step: "execute",
        status: "closed",
        role: "implementer",
        model: "recorded-model",
        session: null,
        tokens: { in: null, out: null },
        opened: "2026-12-03T08:00:00Z",
        closed: "2026-12-03T10:00:00Z",
        base: null,
        ref: "abc1234",
        pr: "majodali/project-orchestrator-service#1",
        summary: "Done today, closed within the last 24 hours.",
        notes: null,
      },
      {
        id: "T002",
        node: "P1-N002",
        step: "execute",
        status: "closed",
        role: "implementer",
        model: "recorded-model",
        session: null,
        tokens: { in: null, out: null },
        opened: "2026-11-27T08:00:00Z",
        closed: "2026-11-28T00:00:00Z",
        base: null,
        ref: "def5678",
        pr: "majodali/project-orchestrator-service#2",
        summary: "Closed more than a day ago.",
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
}

/** Ambient, browser-side only, as the other preview scripts declare
 * their own for the same reason: every `evaluate` callback below runs
 * inside the page over CDP, never in this process. */
declare const document: {
  querySelector(selector: string): {
    textContent: string | null;
    getAttribute(name: string): string | null;
  } | null;
  querySelectorAll(selector: string): ArrayLike<{
    getAttribute(name: string): string | null;
    textContent: string | null;
  }>;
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

async function serveState(state: State): Promise<{
  base: string;
  close: () => void;
}> {
  const repo = new InMemoryRepo();
  const sha = createHash("sha1")
    .update(`progress-strip-check-${Math.random()}`)
    .digest("hex");
  repo.setFile(sha, "orchestration/state.json", stateJson(state));
  repo.heads.set("main", sha);
  const app = createApp({ view: { reader: repo, now: () => NOW } });
  const port = await freePort();
  const server = serve({ fetch: app.fetch, port });
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => server.close(),
  };
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = "majodali/project-orchestrator";
  delete process.env.MCP_AUTH_TOKEN;

  const require = createRequire(import.meta.url);
  const { chromium } = require("playwright") as { chromium: Chromium };
  const browser = await chromium.launch();
  try {
    const cookieValue = signViewCookie(
      VIEW_TOKEN,
      Math.floor(Date.now() / 1000) + 3600,
    );
    const context = await browser.newContext({
      viewport: { width: 1600, height: 1000 },
    });
    const { base, close } = await serveState(fixtureState());
    await context.addCookies([
      { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
    ]);
    const page = await context.newPage();
    const res = await page.goto(`${base}/view/majodali/project-orchestrator`);
    check("the tree page loads", res?.status() === 200);

    // Criterion 1: done against total, the percentage, and the same
    // per plan line.
    const totalText = await page.evaluate(
      () => document.querySelector("[data-progress-total]")?.textContent ?? "",
    );
    check(
      "the done-against-total count and percentage show",
      totalText.includes("5 of 7 done") && totalText.includes("71%"),
      `total=${JSON.stringify(totalText)}`,
    );
    const p1 = await page.evaluate(
      () =>
        document.querySelector('[data-line-progress="P1"]')?.textContent ?? "",
    );
    check(
      "P1's own done-against-total shows",
      p1.includes("4/5") && p1.includes("80%"),
      `P1=${JSON.stringify(p1)}`,
    );
    const p2 = await page.evaluate(
      () =>
        document.querySelector('[data-line-progress="P2"]')?.textContent ?? "",
    );
    check(
      "P2's own done-against-total shows",
      p2.includes("1/2") && p2.includes("50%"),
      `P2=${JSON.stringify(p2)}`,
    );

    // Criterion 3: the 14-day chart, and the no-done-date caveat.
    const bars = await page.evaluate(() => {
      const all = document.querySelectorAll("[data-velocity-chart] > span");
      const out: string[] = [];
      for (let i = 0; i < all.length; i++) {
        out.push(all[i]!.getAttribute("style") ?? "");
      }
      return out;
    });
    check(
      "the chart carries 14 bars, one per day",
      bars.length === 14,
      `bars=${bars.length}`,
    );
    {
      const heights = bars.map((b) => {
        const m = /height:(\d+)%/.exec(b);
        return m ? Number(m[1]) : -1;
      });
      // Oldest (index 0, 2026-11-20) and newest (index 13, 2026-12-03)
      // each carry one done node that day, so both bars are at the
      // chart's tallest (100%); every day with no done node is flat.
      check(
        "the oldest day in the window (13 days ago) carries a full-height bar",
        heights[0] === 100,
        `heights=${JSON.stringify(heights)}`,
      );
      check(
        "today carries a full-height bar",
        heights[13] === 100,
        `heights=${JSON.stringify(heights)}`,
      );
      check(
        "a day with nothing done is flat",
        heights[1] === 0,
        `heights=${JSON.stringify(heights)}`,
      );
      check(
        "the chart's own sum (3) is less than the done count (5): the\n      undated node and the 19-day-old one are both left out",
        heights.filter((h) => h > 0).length === 3,
        `heights=${JSON.stringify(heights)}`,
      );
    }

    const chartLabel = await page.evaluate(
      () =>
        document
          .querySelector("[data-velocity-chart]")
          ?.getAttribute("aria-label") ?? "",
    );
    check(
      "the chart's accessible name gives the counts",
      /(^|\D)1(\D|$)/.test(chartLabel),
      `label=${JSON.stringify(chartLabel)}`,
    );

    const stripText = await page.evaluate(
      () => document.querySelector('[data-band="progress"]')?.textContent ?? "",
    );
    check(
      "the strip says a node with no done date is not counted",
      /done.*date.*not counted/i.test(stripText.replace(/\s+/g, " ")),
      `strip=${JSON.stringify(stripText)}`,
    );

    await context.close();
    close();
  } finally {
    await browser.close();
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
