/**
 * A hand-run check of the owner's queue in the empty panel (node
 * P5-N068, C6, "The owner's queue in the empty panel", criterion 1) —
 * the same pattern `landingBandOneCheck.ts` uses. It serves a fixture
 * with:
 *
 *   - one node with an open decision (P9-N001);
 *   - one node the owner has held gated (P9-N002);
 *   - one node the owner has held blocked (P9-N003);
 *   - one node whose start waits on the owner's approval, with no
 *     hold of its own (P9-N004);
 *   - one plain, actionable node the queue leaves out (P9-N005);
 *   - a check node, held gated, under P9-N001 (P9-N006): held, but a
 *     check node, so it counts in neither total (the status chips'
 *     and the index page's own convention);
 *   - a second, already-answered decision (on P9-N002) and a project
 *     decision naming no node, neither of which the queue counts.
 *
 * and checks, in one browser session, with nothing selected:
 *
 *   1. the panel is not hidden and carries the owner's queue
 *      (`[data-owner-queue]`);
 *   2. each of the three groups' counts match the fixture: one open
 *      decision, one start waiting on approval, two held nodes;
 *   3. each group's list names exactly the nodes above, the check
 *      node and the plain node named in neither;
 *   4. a click of one of the queue's own links selects that node,
 *      the same way a tree row's title does;
 *   5. closing the panel restores the owner's queue, with the same
 *      counts, rather than leaving it empty.
 *
 *   npx tsx src/view/preview/ownerQueueCheck.ts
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

const VIEW_TOKEN = "preview-owner-queue-check-token";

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

function fixtureState(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      {
        id: "P9-N001",
        kind: "work",
        title: "The node with an open decision",
        outcome: "It exists and works.",
        stage: "broken-down",
        parent: null,
        repository: null,
        after: [],
        hold: null,
        start: "auto",
        nextStep: "execute",
        docs: { plan: null, spec: null },
        done: null,
        note: null,
      },
      {
        id: "P9-N002",
        kind: "work",
        title: "The node the owner has held gated",
        outcome: "It exists and works.",
        stage: "planned",
        parent: null,
        repository: null,
        after: [],
        hold: { kind: "gated", reason: "owner review" },
        start: "auto",
        nextStep: "execute",
        docs: { plan: null, spec: null },
        done: null,
        note: null,
      },
      {
        id: "P9-N003",
        kind: "work",
        title: "The node the owner has held blocked",
        outcome: "It exists and works.",
        stage: "specified",
        parent: null,
        repository: null,
        after: [],
        hold: { kind: "blocked", reason: "no credential" },
        start: "auto",
        nextStep: "execute",
        docs: { plan: null, spec: null },
        done: null,
        note: null,
      },
      {
        id: "P9-N004",
        kind: "work",
        title: "The node whose start waits on approval",
        outcome: "It exists and works.",
        stage: "specified",
        parent: null,
        repository: null,
        after: [],
        hold: null,
        start: "approve",
        nextStep: "execute",
        docs: { plan: null, spec: null },
        done: null,
        note: null,
      },
      {
        id: "P9-N005",
        kind: "work",
        title: "A plain node the queue leaves out",
        outcome: "It exists and works.",
        stage: "specified",
        parent: null,
        repository: null,
        after: [],
        hold: null,
        start: "auto",
        nextStep: "execute",
        docs: { plan: null, spec: null },
        done: null,
        note: null,
      },
      {
        id: "P9-N006",
        kind: "check",
        title: "A check node also held, counted in neither total",
        outcome: "It exists and works.",
        stage: "specified",
        parent: "P9-N001",
        repository: null,
        after: [],
        hold: { kind: "gated", reason: "a question raised at verification" },
        start: "auto",
        nextStep: "execute",
        docs: { plan: null, spec: null },
        done: null,
        note: null,
      },
    ],
    tasks: [],
    decisions: [
      {
        id: "D001",
        node: "P9-N001",
        question: "Which way should this go?",
        options: [],
        default: "either",
        chosen: null,
        decided: null,
        rationale: null,
        answeredBy: null,
        ownerWords: null,
        standing: false,
        source: null,
        replaces: null,
        replacedBy: null,
      },
      {
        id: "D002",
        node: null,
        question: "A project decision naming no node",
        options: [],
        default: "yes",
        chosen: null,
        decided: null,
        rationale: null,
        answeredBy: null,
        ownerWords: null,
        standing: false,
        source: null,
        replaces: null,
        replacedBy: null,
      },
      {
        id: "D003",
        node: "P9-N002",
        question: "Already answered, so not in the queue",
        options: [],
        default: "yes",
        chosen: "yes",
        decided: "2026-11-01",
        rationale: null,
        answeredBy: null,
        ownerWords: null,
        standing: false,
        source: null,
        replaces: null,
        replacedBy: null,
      },
    ],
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
  click(selector: string): Promise<void>;
  evaluate<T, A = undefined>(fn: (arg: A) => T, arg?: A): Promise<T>;
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
}

/** Ambient, browser-side only, as the other preview scripts declare
 * their own for the same reason: every `evaluate`/`waitForFunction`
 * callback below runs inside the page over CDP, never in this
 * process, but this file is checked against Node's lib (no DOM). */
interface AmbientElement {
  textContent: string | null;
  hasAttribute(name: string): boolean;
  getAttribute(name: string): string | null;
  querySelectorAll(selector: string): {
    length: number;
    [i: number]: AmbientElement;
  };
}
declare const document: {
  querySelector(selector: string): AmbientElement | null;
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

/** The count a group's own header carries (`data-queue-count`). */
async function groupCount(page: Page, key: string): Promise<number> {
  return page.evaluate((k: string) => {
    const el = document.querySelector(`[data-queue-count="${k}"]`);
    return el && el.textContent !== null ? Number(el.textContent) : -1;
  }, key);
}

/** The node identifiers a group's own list links to, in document order. */
async function groupIds(page: Page, key: string): Promise<string[]> {
  return page.evaluate((k: string) => {
    const list = document.querySelector(`[data-queue-list="${k}"]`);
    if (!list) return [];
    const all = list.querySelectorAll("[data-select]");
    const out: string[] = [];
    for (let i = 0; i < all.length; i++) {
      out.push(all[i]!.getAttribute("data-select") ?? "");
    }
    return out;
  }, key);
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = "majodali/project-orchestrator";
  delete process.env.MCP_AUTH_TOKEN;

  const repo = new InMemoryRepo();
  const sha = createHash("sha1").update("owner-queue-check").digest("hex");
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
      viewport: { width: 1600, height: 1000 },
    });
    await context.addCookies([
      { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
    ]);
    const page = await context.newPage();
    const res = await page.goto(`${base}/view/majodali/project-orchestrator`);
    check("loads", res?.status() === 200, `status=${res?.status()}`);
    await page.waitForFunction(
      () => !!document.querySelector("[data-owner-queue]"),
      undefined,
      { timeout: 5_000 },
    );

    const panelHidden = await page.evaluate(() => {
      const panel = document.querySelector("[data-node-panel]");
      return panel ? panel.hasAttribute("hidden") : true;
    });
    check("with nothing selected, the panel is not hidden", !panelHidden);

    check(
      "one open decision",
      (await groupCount(page, "decisions")) === 1,
      String(await groupCount(page, "decisions")),
    );
    check(
      "one start waiting on approval",
      (await groupCount(page, "approval")) === 1,
      String(await groupCount(page, "approval")),
    );
    check(
      "two held nodes (the check node counts in neither total)",
      (await groupCount(page, "held")) === 2,
      String(await groupCount(page, "held")),
    );

    const decisionIds = await groupIds(page, "decisions");
    check(
      "the open decision names its node, P9-N001",
      decisionIds.length === 1 && decisionIds[0] === "P9-N001",
      JSON.stringify(decisionIds),
    );
    const approvalIds = await groupIds(page, "approval");
    check(
      "the start waiting on approval names P9-N004",
      approvalIds.length === 1 && approvalIds[0] === "P9-N004",
      JSON.stringify(approvalIds),
    );
    const heldIds = await groupIds(page, "held");
    check(
      "the held nodes are exactly P9-N002 and P9-N003",
      heldIds.length === 2 &&
        heldIds.includes("P9-N002") &&
        heldIds.includes("P9-N003"),
      JSON.stringify(heldIds),
    );
    check(
      "the plain node, P9-N005, is named nowhere in the queue",
      ![...decisionIds, ...approvalIds, ...heldIds].includes("P9-N005"),
    );
    check(
      "the check node, P9-N006, is named nowhere in the queue",
      ![...decisionIds, ...approvalIds, ...heldIds].includes("P9-N006"),
    );

    // 4. A click of one of the queue's own links selects that node,
    // the same as a tree row's title.
    await page.click('[data-queue-list="approval"] [data-select="P9-N004"]');
    await page.waitForFunction(
      () =>
        document
          .querySelector("[data-node-panel]")
          ?.getAttribute("data-selected") === "P9-N004",
      undefined,
      { timeout: 5_000 },
    );
    const selectedPanel = await page.evaluate(
      () => !!document.querySelector('[data-node-panel-for="P9-N004"]'),
    );
    check("the queue's link selects the node", selectedPanel);

    // 5. Closing the panel restores the owner's queue, not an empty
    // one, with the same counts as before.
    await page.click("[data-panel-close]");
    await page.waitForFunction(
      () => !!document.querySelector("[data-owner-queue]"),
      undefined,
      { timeout: 5_000 },
    );
    check(
      "closing the panel restores the owner's queue, still counting two held nodes",
      (await groupCount(page, "held")) === 2,
      String(await groupCount(page, "held")),
    );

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
