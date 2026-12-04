/**
 * A hand-run check of the row above the tree's shown-of-total count
 * (D476, node P5-N075, criterion 2) — the same pattern
 * `searchCheck.ts` and `collapseAllCheck.ts` use, and for the same
 * reason: the count follows fold and search state, DOM behaviour
 * `appScript.ts` runs in a browser, which `npm test`'s fakes never
 * execute.
 *
 *   npx tsx src/view/preview/shownCountCheck.ts
 *
 * It serves a fixture tree over an in-memory repository, with:
 *
 * - `P1-N001` a root, `P1-N002` its child, `P1-N003` a grandchild leaf
 *   — none needs the owner, so the server's default fold leaves
 *   `P1-N001` closed (`isDefaultOpen`, ../treePage.ts), hiding
 *   `P1-N002` and `P1-N003`;
 * - `P1-N010` and `P1-N020`, two unrelated leaf roots that show either
 *   way, a title of one carrying the term "zephyr".
 *
 * Five nodes in all. Over one browser session it checks:
 *
 *   1. the page opens already showing the server's own default fold's
 *      count — "3 of 5 shown" — with no script needed to produce the
 *      first number;
 *   2. opening the branch by hand raises the shown count by one for
 *      each row the fold reveals;
 *   3. "Collapse all" takes the count back to the default;
 *   4. typing a term that matches one node shows that match's own
 *      count, not the larger number of rows its ancestor path would
 *      force open on a deeper match;
 *   5. clearing the box restores the fold-state count.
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

const VIEW_TOKEN = "preview-shown-count-check-token";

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

/** A plain work node, specified, with no hold: the server's default
 * fold (`isDefaultOpen`, ../treePage.ts) leaves every node with
 * children closed, since none of them needs the owner. */
function plainNode(opts: {
  id: string;
  title: string;
  parent: string | null;
}): State["nodes"][number] {
  return {
    id: opts.id,
    kind: "work",
    title: opts.title,
    outcome: `${opts.title} exists and works.`,
    stage: "specified",
    parent: opts.parent,
    repository: null,
    nextStep: "execute",
    after: [],
    hold: null,
    start: "auto",
    docs: { plan: null, spec: null },
    done: null,
    note: null,
  };
}

function fixtureState(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      plainNode({ id: "P1-N001", title: "Alpha root", parent: null }),
      plainNode({ id: "P1-N002", title: "Bravo branch", parent: "P1-N001" }),
      plainNode({ id: "P1-N003", title: "Charlie leaf", parent: "P1-N002" }),
      plainNode({ id: "P1-N010", title: "Zephyr root", parent: null }),
      plainNode({ id: "P1-N020", title: "Omega root", parent: null }),
    ],
    tasks: [],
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
  click(selector: string): Promise<void>;
  fill(selector: string, value: string): Promise<void>;
  evaluate<T, A = undefined>(fn: (arg: A) => T, arg?: A): Promise<T>;
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
}

interface AmbientElement {
  getAttribute(name: string): string | null;
  textContent: string;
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

async function shownCount(
  page: Page,
): Promise<{ shown: string; total: string }> {
  return page.evaluate(() => {
    const el = document.querySelector("[data-shown-count]");
    return {
      shown: el ? (el.getAttribute("data-count-shown") ?? "") : "",
      total: el ? (el.getAttribute("data-count-total") ?? "") : "",
    };
  });
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = "majodali/project-orchestrator";
  delete process.env.MCP_AUTH_TOKEN;

  const repo = new InMemoryRepo();
  const sha = createHash("sha1").update("shown-count-check").digest("hex");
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
    await page.goto(`${base}/view/majodali/project-orchestrator`);
    await page.waitForFunction(
      () => !!document.querySelector('li[data-node="P1-N020"]'),
      undefined,
      { timeout: 5_000 },
    );

    // 1. The server's own default fold: P1-N001 shows, P1-N002 and
    // P1-N003 are folded away under it, P1-N010 and P1-N020 are leaf
    // roots that always show. 3 of 5.
    let counts = await shownCount(page);
    check(
      "the page opens already showing the server's own default fold's count",
      counts.shown === "3" && counts.total === "5",
      `shown=${counts.shown} total=${counts.total}`,
    );

    // 2. Opening the branch by hand raises the count by one per row
    // the fold reveals (P1-N002; P1-N003 stays folded under it, since
    // it needs the owner no more than P1-N002 does).
    await page.click('li[data-node="P1-N001"] > details > summary');
    await page.waitForFunction(
      () =>
        document
          .querySelector("[data-shown-count]")
          ?.getAttribute("data-count-shown") === "4",
      undefined,
      { timeout: 5_000 },
    );
    counts = await shownCount(page);
    check(
      "opening a branch by hand raises the shown count by what it reveals",
      counts.shown === "4" && counts.total === "5",
      `shown=${counts.shown} total=${counts.total}`,
    );

    // 3. "Collapse all" takes the count back to the default.
    await page.click("[data-collapse-all]");
    await page.waitForFunction(
      () =>
        document
          .querySelector("[data-shown-count]")
          ?.getAttribute("data-count-shown") === "3",
      undefined,
      { timeout: 5_000 },
    );
    counts = await shownCount(page);
    check(
      '"Collapse all" takes the count back to the default fold\'s own number',
      counts.shown === "3" && counts.total === "5",
      `shown=${counts.shown} total=${counts.total}`,
    );

    // 4. A search for "zephyr" matches one node (P1-N010, a root with
    // no ancestor path to force open): the count is the match itself,
    // not a larger number some other match's ancestor path would add.
    await page.fill("[data-search-input]", "zephyr");
    await page.waitForFunction(
      () =>
        document
          .querySelector("[data-shown-count]")
          ?.getAttribute("data-count-shown") === "1",
      undefined,
      { timeout: 5_000 },
    );
    counts = await shownCount(page);
    check(
      "a search shows the matches themselves, not the fold's own count",
      counts.shown === "1" && counts.total === "5",
      `shown=${counts.shown} total=${counts.total}`,
    );

    // A deeper match (P1-N003, two levels under its root) forces its
    // whole ancestor path open too, but the count still names the one
    // match, not the path's extra rows.
    await page.fill("[data-search-input]", "charlie");
    await page.waitForFunction(
      () =>
        document
          .querySelector("[data-shown-count]")
          ?.getAttribute("data-count-shown") === "1",
      undefined,
      { timeout: 5_000 },
    );
    counts = await shownCount(page);
    check(
      "a deeper match's own ancestor path does not inflate the count",
      counts.shown === "1" && counts.total === "5",
      `shown=${counts.shown} total=${counts.total}`,
    );

    // 5. Clearing the box restores the fold-state count — back to the
    // default, since "Collapse all" is what last set the fold.
    await page.fill("[data-search-input]", "");
    await page.waitForFunction(
      () =>
        document
          .querySelector("[data-shown-count]")
          ?.getAttribute("data-count-shown") === "3",
      undefined,
      { timeout: 5_000 },
    );
    counts = await shownCount(page);
    check(
      "clearing the box restores the fold-state count",
      counts.shown === "3" && counts.total === "5",
      `shown=${counts.shown} total=${counts.total}`,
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
