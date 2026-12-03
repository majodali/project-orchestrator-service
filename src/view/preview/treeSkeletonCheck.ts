/**
 * A hand-run check of the tree served as data (node P5-N020, X3 of
 * the specification of P5-N003, "One page, and the calls it makes"
 * and "Where the view's own state lives"), against a real browser —
 * the same pattern `changedSinceCheck.ts` and `dependencyHighlightCheck.ts`
 * use, and for the same reason: this is `localStorage` and network
 * behaviour `appScript.ts` runs in a browser, which `npm test`'s
 * fakes never execute. `test/viewTreeSkeleton.test.ts` covers the
 * route itself (its shape, its bytes against the whole page); this
 * script is the one place the script's own choice of call, and the
 * folds and the unfold mode surviving a reload, run and get checked.
 *
 *   npx tsx src/view/preview/treeSkeletonCheck.ts
 *
 * It starts `createApp()` on a free port over an in-memory repository
 * this script can move the head of, so it can simulate a new commit
 * mid-check without touching GitHub (read-only: this check makes no
 * write). It checks, in one browser session:
 *
 *   1. toggling a node's fold by hand, then a real reload (no
 *      `?open=`), keeps that fold: the server's own default is
 *      overridden by what `localStorage` remembers;
 *   2. visiting `?open=all` remembers "all" as the new preference,
 *      and a further plain reload still shows every node open, with
 *      "everything" marked as the active mode, though the server's
 *      own default for a plain reload is "owner";
 *   3. a background update (a commit made while the tab is open, no
 *      typed text, no node added or removed) fetches the skeleton
 *      (`/api/tree`), not the whole page.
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

const VIEW_TOKEN = "preview-tree-skeleton-check-token";

/** The same shape as `test/support/view.ts`'s `FakeRepository`, kept
 * apart from `test/` so this script does not import test-only code
 * into the preview path. Read-only: this check makes no write. */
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

/** Two roots, each with one child, so the tree carries two
 * `<details>` elements to toggle; the same shape
 * `selfUpdateCheck.ts` uses, and for the same reason. Neither root
 * needs the owner, so "owner" mode (the default) folds both on
 * load. */
function stateAt(revision: number): State {
  const child = (
    id: string,
    parent: string,
    title: string,
  ): State["nodes"][number] => ({
    id,
    kind: "work",
    title,
    outcome: `${title} exists and works.`,
    stage: "specified",
    parent,
    repository: null,
    nextStep: "execute",
    after: [],
    hold: null,
    start: "auto",
    docs: { plan: null, spec: null },
    done: null,
    note: null,
  });
  const root = (id: string, title: string): State["nodes"][number] => ({
    id,
    kind: "work",
    title,
    outcome: `${title} exists and works.`,
    stage: "broken-down",
    parent: null,
    repository: null,
    nextStep: "execute",
    after: [],
    hold: null,
    start: "auto",
    docs: { plan: null, spec: null },
    done: null,
    note: null,
  });
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      root("P1-N001", `Root one, revision ${revision}`),
      child("P1-N002", "P1-N001", "A child of root one"),
      root("P1-N010", "Root two"),
      child("P1-N011", "P1-N010", "A child of root two"),
    ],
    tasks: [],
    decisions: [],
  };
}

function stateJson(state: State): string {
  return JSON.stringify(state, null, 2) + "\n";
}

function commit(repo: InMemoryRepo, revision: number): string {
  const content = stateJson(stateAt(revision));
  const hash = createHash("sha1").update(`rev-${revision}`).digest("hex");
  repo.setFile(hash, "orchestration/state.json", content);
  repo.heads.set("main", hash);
  return hash;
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
interface PageResponse {
  url(): string;
}
interface Page {
  goto(url: string): Promise<{ status(): number } | null>;
  reload(): Promise<{ status(): number } | null>;
  click(selector: string): Promise<void>;
  /** A real function, run in the page over CDP: a *string* here would
   * be parsed by the page's own `eval`, which the strict CSP this
   * node adds (`script-src 'self'`, no `'unsafe-eval'`) refuses. */
  evaluate<T, A = undefined>(fn: (arg: A) => T, arg?: A): Promise<T>;
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
  waitForResponse(
    predicate: (response: PageResponse) => boolean,
    options?: { timeout?: number },
  ): Promise<PageResponse>;
}

/** Ambient, browser-side only: every `page.evaluate`/`waitForFunction`
 * callback below runs inside the page over CDP, never in this
 * process, but this file is checked against Node's lib (no DOM), so
 * `document` is declared loosely here rather than by adding the DOM
 * lib to the whole project for one script (the same reason the other
 * preview checks declare their own). */
declare const document: {
  querySelector(selector: string): {
    open?: boolean;
    getAttribute(name: string): string | null;
    tagName?: string;
  } | null;
  querySelectorAll(selector: string): Array<{
    open: boolean;
    parentElement: { getAttribute(name: string): string | null } | null;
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

/** Whether the `<details>` for `nodeId` is open, or null if the row
 * is not on the page. */
async function foldOf(page: Page, nodeId: string): Promise<boolean | null> {
  return page.evaluate((id) => {
    const all = document.querySelectorAll("li[data-node] > details");
    for (let i = 0; i < all.length; i++) {
      const li = all[i]!.parentElement;
      if (li && li.getAttribute("data-node") === id) return all[i]!.open;
    }
    return null;
  }, nodeId);
}

async function activeMode(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const el = document.querySelector("strong[data-open-mode]");
    return el ? el.getAttribute("data-open-mode") : null;
  });
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = "majodali/project-orchestrator";
  delete process.env.MCP_AUTH_TOKEN;

  const repo = new InMemoryRepo();
  commit(repo, 1);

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

    // 1 and 2: folds and the unfold mode survive a reload (D224).
    {
      const context = await browser.newContext({
        viewport: { width: 1200, height: 800 },
      });
      await context.addCookies([
        { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
      ]);
      const page = await context.newPage();
      await page.goto(`${base}/view/majodali/project-orchestrator`);

      check(
        "the default ('owner') mode folds both roots: nothing needs the owner",
        (await foldOf(page, "P1-N001")) === false &&
          (await foldOf(page, "P1-N010")) === false,
      );

      // Toggle one root open by hand.
      await page.click('li[data-node="P1-N001"] > details > summary');
      check("the click opened it", (await foldOf(page, "P1-N001")) === true);

      await page.reload();
      await page.waitForFunction(
        () => !!document.querySelector("[data-tree]"),
        undefined,
        { timeout: 5_000 },
      );
      check(
        "a plain reload keeps the manually-opened fold, though the server's own default would close it",
        (await foldOf(page, "P1-N001")) === true,
      );
      check(
        "the other root, never toggled, stays at the server's default",
        (await foldOf(page, "P1-N010")) === false,
      );

      // Visit the shareable "everything" link; it opens every
      // `<details>`, and the script remembers it as the new
      // preference.
      await page.goto(`${base}/view/majodali/project-orchestrator?open=all`);
      check(
        '"everything" opens every node',
        (await foldOf(page, "P1-N010")) === true,
      );

      // A further plain reload (no `?open=`, the server's own
      // default is "owner") still shows everything open, and
      // "everything" reads as the active mode.
      await page.goto(`${base}/view/majodali/project-orchestrator`);
      await page.waitForFunction(
        () => !!document.querySelector("[data-tree]"),
        undefined,
        { timeout: 5_000 },
      );
      check(
        "a plain reload after visiting '?open=all' still shows every node open",
        (await foldOf(page, "P1-N001")) === true &&
          (await foldOf(page, "P1-N010")) === true,
      );
      check(
        "'everything' reads as the active mode, not the server's own 'owner' default",
        (await activeMode(page)) === "all",
      );

      await context.close();
    }

    // 3: a background update fetches the skeleton, not the whole
    // page (node P5-N020, X3).
    {
      const context = await browser.newContext({
        viewport: { width: 1200, height: 800 },
      });
      await context.addCookies([
        { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
      ]);
      const page = await context.newPage();
      await page.goto(`${base}/view/majodali/project-orchestrator`);
      await page.waitForFunction(
        () => !!document.querySelector("[data-tree]"),
        undefined,
        { timeout: 5_000 },
      );

      const responsePromise = page.waitForResponse(
        (res) =>
          /\/majodali\/project-orchestrator(\/api\/tree)?$/.test(res.url()),
        { timeout: 8_000 },
      );
      commit(repo, 2); // the node set is unchanged: the common case
      const response = await responsePromise;
      check(
        "the background update fetches the skeleton, not the whole page",
        /\/api\/tree$/.test(response.url()),
        response.url(),
      );

      await context.close();
    }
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
