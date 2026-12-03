/**
 * A hand-run check of the nodes-changed-since-a-SHA marking (node
 * P5-N019, X2 of the specification of P5-N003, "Nodes worked on
 * unattended, and rework"), against a real browser — the same
 * pattern `nextAttentionCheck.ts` and `selfUpdateCheck.ts` use, and
 * for the same reason: this is `localStorage` and DOM behaviour
 * `appScript.ts` runs in a browser, which `npm test`'s fakes never
 * execute.
 *
 *   npx tsx src/view/preview/changedSinceCheck.ts
 *
 * It starts `createApp()` on a free port over an in-memory repository
 * this script can move the head of, so it can simulate a new commit
 * mid-check without touching GitHub. It checks, in one browser
 * session (one `localStorage`):
 *
 *   1. on a first visit, with nothing remembered yet, no row is
 *      marked changed, and the page's own SHA is now remembered;
 *   2. after a commit that changes one node and a reload, that node's
 *      row, and no other, carries "changed since you last looked",
 *      and the new SHA is now remembered;
 *   3. a further reload with no new commit marks nothing: the owner
 *      has already seen this SHA.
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
import { StateStore } from "../../model/store.js";
import type {
  CommitRequest,
  CommitResult,
  GitWriter,
} from "../../planRegister/gitWriter.js";
import { GitConflictError } from "../../planRegister/gitWriter.js";
import type {
  CommitReader,
  ResolvedCommit,
} from "../../planRegister/registerFetcher.js";
import { GithubFetchError } from "../../planRegister/registerFetcher.js";
import { signViewCookie, VIEW_COOKIE_NAME } from "../viewAuth.js";

const VIEW_TOKEN = "preview-changed-since-check-token";

/** The scoped `localStorage` key `appScript.ts`'s `scopedKey` builds
 * for this check's one project (P2-N057, D224): the key name, a
 * colon, and the project's own view path. */
const LAST_SEEN_SHA_KEY =
  "view-last-seen-sha:/view/majodali/project-orchestrator";

/** The same shape as `test/support/view.ts`'s `FakeRepository`, kept
 * apart from `test/` (`nextAttentionCheck.ts`'s `InMemoryRepo`,
 * copied for the same reason it is not shared with `test/` or that
 * script). */
class InMemoryRepo implements CommitReader, GitWriter {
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

  async commitFiles(request: CommitRequest): Promise<CommitResult> {
    const head = this.heads.get(request.branch);
    if (head !== request.expectedHeadSha) {
      throw new GitConflictError(
        request.branch,
        request.expectedHeadSha,
        head ?? null,
      );
    }
    const hash = createHash("sha1").update(
      request.expectedHeadSha + request.message,
    );
    for (const [path, content] of request.files)
      hash.update(path).update(content);
    const sha = hash.digest("hex");
    const files = new Map(this.files.get(request.expectedHeadSha) ?? []);
    for (const [path, content] of request.files) files.set(path, content);
    this.files.set(sha, files);
    this.heads.set(request.branch, sha);
    return { sha };
  }
}

function stateAt(secondTitle: string): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      {
        id: "P1-N001",
        kind: "work",
        title: "The root",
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
        id: "P1-N002",
        kind: "work",
        title: secondTitle,
        outcome: "It exists and works.",
        stage: "specified",
        parent: "P1-N001",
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
        id: "P1-N003",
        kind: "work",
        title: "A node that never changes",
        outcome: "It exists and works.",
        stage: "specified",
        parent: "P1-N001",
        repository: null,
        after: [],
        hold: null,
        start: "auto",
        nextStep: "execute",
        docs: { plan: null, spec: null },
        done: null,
        note: null,
      },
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
  reload(): Promise<{ status(): number } | null>;
  isVisible(selector: string): Promise<boolean>;
  /** A real function, run in the page over CDP: a *string* here would
   * be parsed by the page's own `eval`, which the strict CSP this
   * view adds (`script-src 'self'`, no `'unsafe-eval'`) refuses. */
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
declare const document: {
  querySelector(
    selector: string,
  ): { getAttribute(name: string): string | null } | null;
};
declare const window: {
  localStorage: { getItem(key: string): string | null };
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

async function rememberedSha(page: Page): Promise<string | null> {
  return page.evaluate(
    (key) => window.localStorage.getItem(key),
    LAST_SEEN_SHA_KEY,
  );
}

async function pageSha(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const el = document.querySelector("[data-sha]");
    return el ? (el as unknown as { textContent: string }).textContent : null;
  });
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = "majodali/project-orchestrator";
  delete process.env.MCP_AUTH_TOKEN;

  const repo = new InMemoryRepo();
  const sha1 = createHash("sha1").update("rev-1").digest("hex");
  repo.setFile(sha1, "orchestration/state.json", stateJson(stateAt("Before")));
  repo.heads.set("main", sha1);

  const store = new StateStore({ reader: repo, writer: repo });
  const app = createApp({ view: { reader: repo, store } });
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

    // 1. First visit: nothing remembered, nothing marked, the SHA is
    // now remembered.
    await page.goto(`${base}/view/majodali/project-orchestrator`);
    await page.waitForFunction(
      (key) => !!window.localStorage.getItem(key),
      LAST_SEEN_SHA_KEY,
      { timeout: 5000 },
    );
    check(
      "a first visit marks nothing changed",
      !(await page.isVisible("[data-changed-flag]")),
    );
    const remembered1 = await rememberedSha(page);
    const shownSha1 = await pageSha(page);
    check(
      "the page's own SHA is remembered after the first visit",
      remembered1 === shownSha1,
      `remembered ${remembered1}, shown ${shownSha1}`,
    );

    // 2. A commit changes one node; a reload marks only that node.
    const sha2 = createHash("sha1").update("rev-2").digest("hex");
    repo.setFile(sha2, "orchestration/state.json", stateJson(stateAt("After")));
    repo.heads.set("main", sha2);
    await page.reload();
    await page.waitForFunction(
      () => {
        const row = document.querySelector('li[data-node="P1-N002"]');
        return !!row && row.getAttribute("data-node") === "P1-N002";
      },
      undefined,
      { timeout: 5000 },
    );
    await page.waitForFunction(
      () => !!document.querySelector("[data-changed-flag]"),
      undefined,
      { timeout: 5000 },
    );
    const changedRows = await page.evaluate(() =>
      Array.prototype.slice
        .call(
          (
            document as unknown as { querySelectorAll(s: string): unknown[] }
          ).querySelectorAll("[data-changed-flag]"),
        )
        .map((el) => {
          const row = (
            el as {
              closest(
                s: string,
              ): { getAttribute(n: string): string | null } | null;
            }
          ).closest("li[data-node]");
          return row ? row.getAttribute("data-node") : null;
        }),
    );
    check(
      "only the changed node is flagged",
      Array.isArray(changedRows) &&
        changedRows.length === 1 &&
        changedRows[0] === "P1-N002",
      JSON.stringify(changedRows),
    );
    const remembered2 = await rememberedSha(page);
    check(
      "the new SHA is remembered after the reload",
      remembered2 === sha2,
      `remembered ${remembered2}, new commit ${sha2}`,
    );

    // 3. A further reload with no new commit marks nothing: the owner
    // has already seen this SHA.
    await page.reload();
    await page.waitForFunction(
      (key) => !!window.localStorage.getItem(key),
      LAST_SEEN_SHA_KEY,
      { timeout: 5000 },
    );
    check(
      "a reload at the same SHA marks nothing further",
      !(await page.isVisible("[data-changed-flag]")),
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
