/**
 * A hand-run check of two things no fake browser proves (node P5-N089,
 * criterion 4): that a github.com link in the node page or the node
 * panel actually opens in a new tab when clicked — `target="_blank"`
 * is an attribute `npm test`'s fakes can read, but only a real click
 * in a real browser proves it opens away rather than navigating the
 * same tab — and that every task the panel and the page show carries
 * its session, once rendered.
 *
 *   npx tsx src/view/preview/githubNewTabAndSessionLinksCheck.ts
 *
 * Serves one node with a linked plan document and one closed task
 * naming a pull request and a session, then in one browser session:
 * on the node page, clicks the plan document's link and the task's
 * pull-request link, each in turn, and checks each opens a new tab at
 * the right github.com URL, with `rel` carrying `noopener`; does the
 * same for the panel's own criteria-document link and pull-request
 * link; and checks the session each task carries is linked on both
 * surfaces (criterion 2).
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
  PullRequestDetails,
  PullRequestDetailsAnswer,
} from "../../planRegister/pullRequestDetails.js";
import type {
  CommitReader,
  ResolvedCommit,
} from "../../planRegister/registerFetcher.js";
import { GithubFetchError } from "../../planRegister/registerFetcher.js";
import { signViewCookie, VIEW_COOKIE_NAME } from "../viewAuth.js";

const VIEW_TOKEN = "preview-github-new-tab-session-links-check-token";
const OWNER = "majodali";
const REPO = "project-orchestrator";
const FILE_OWNER = "majodali";
const FILE_REPO = "project-orchestrator-service";
const PR = `${FILE_OWNER}/${FILE_REPO}#204`;
const NODE_ID = "P9-N001";
const PLAN_PATH = "docs/plans/p5-n089/plan.md";
const SESSION = "session_abc123def456";

class InMemoryRepo implements CommitReader {
  readonly owner = OWNER;
  readonly repo = REPO;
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

class FixedPullRequestDetails implements PullRequestDetails {
  async describe(refs: readonly string[]): Promise<PullRequestDetailsAnswer> {
    return {
      readable: refs.map((ref) => ({
        ref,
        repository: FILE_REPO,
        number: 204,
        title: "The part to build",
        description: "",
        headSha: "e".repeat(40),
        open: true,
        merged: false,
        mergeable: true,
        mergeableState: "clean",
        mergeCommitSha: null,
        checks: [{ name: "build", conclusion: "success" }],
      })),
      unreadable: [],
    };
  }
}

function stateAt(): State {
  return {
    schema: 0,
    project: `${OWNER}/${REPO}`,
    nodes: [
      {
        id: NODE_ID,
        kind: "work",
        title: "The node this check opens github.com links from",
        outcome: "It exists and works.",
        stage: "executing",
        parent: null,
        repository: `${FILE_OWNER}/${FILE_REPO}`,
        after: [],
        hold: null,
        start: "auto",
        nextStep: "execute",
        docs: { plan: PLAN_PATH, spec: null },
        done: null,
        note: null,
      },
    ],
    tasks: [
      {
        id: "T001",
        node: NODE_ID,
        step: "execute",
        status: "closed",
        role: "implementer",
        model: "recorded-model",
        session: SESSION,
        tokens: { in: null, out: null },
        opened: "2026-12-01T10:00:00Z",
        closed: "2026-12-01T12:00:00Z",
        base: null,
        ref: "a".repeat(40),
        pr: PR,
        summary: "Built the part.",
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
  route(url: string, handler: (route: Route) => unknown): Promise<void>;
  close(): Promise<void>;
}
interface Route {
  fulfill(response: {
    status: number;
    contentType: string;
    body: string;
  }): Promise<void>;
}
interface Page {
  goto(url: string): Promise<{ status(): number } | null>;
  click(selector: string): Promise<void>;
  content(): Promise<string>;
  getAttribute(selector: string, name: string): Promise<string | null>;
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
  /** The page a `target="_blank"` link opens — the one thing a real
   * browser proves that a static read of the HTML cannot (criterion
   * 1's own "opens in a new tab", not just the attribute that asks for
   * it). */
  waitForEvent(event: "popup", options?: { timeout?: number }): Promise<Page>;
  url(): string;
  close(): Promise<void>;
}

declare const document: {
  querySelector(selector: string): unknown;
};

/** `true` once `document.querySelector(selector)` finds something —
 * the shape `page.waitForFunction` wants, with the selector passed as
 * `arg` rather than closed over: a closure over this module's own
 * constants would run in the browser, which has never heard of
 * them. */
function elementExists(selector: string): boolean {
  return !!document.querySelector(selector);
}

let failed = false;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) {
    console.log(`PASS — ${name}${detail ? `: ${detail}` : ""}`);
  } else {
    failed = true;
    console.error(`FAIL — ${name}${detail ? `: ${detail}` : ""}`);
  }
}

/** Clicks `selector`, waits for the popup it opens, and checks the
 * popup's URL and, read straight off the clicked element, that `rel`
 * carries `noopener` (criterion 1). Closes the popup before
 * returning. */
async function checkOpensNewTab(
  page: Page,
  label: string,
  selector: string,
  expectedUrlPrefix: string,
): Promise<void> {
  const rel = await page.getAttribute(selector, "rel");
  const target = await page.getAttribute(selector, "target");
  const [popup] = await Promise.all([
    page.waitForEvent("popup", { timeout: 5_000 }),
    page.click(selector),
  ]);
  check(
    `${label}: opens in a new tab (target="_blank")`,
    target === "_blank",
    String(target),
  );
  check(
    `${label}: rel carries noopener`,
    !!rel && rel.includes("noopener"),
    String(rel),
  );
  check(
    `${label}: the new tab opens the right github.com URL`,
    popup.url().startsWith(expectedUrlPrefix),
    popup.url(),
  );
  await popup.close();
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = `${OWNER}/${REPO}`;
  delete process.env.MCP_AUTH_TOKEN;

  const repo = new InMemoryRepo();
  const sha = createHash("sha1").update("rev-1").digest("hex");
  repo.setFile(sha, "orchestration/state.json", stateJson(stateAt()));
  repo.heads.set("main", sha);

  const app = createApp({
    view: { reader: repo, pullRequestDetails: new FixedPullRequestDetails() },
  });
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
      viewport: { width: 1200, height: 900 },
    });
    await context.addCookies([
      { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
    ]);
    // Never actually reach github.com: a real response (a redirect
    // among them) could change the new tab's URL before this check
    // reads it, over a network this check has no business depending
    // on (the view's own rule of making no GitHub call of its own,
    // src/view/mergeWatchFailures.ts's doc comment, extended here to
    // this check). A fulfilled, redirect-free stub response leaves
    // the tab's URL exactly what the link's `href` asked for.
    await context.route("https://github.com/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: "<!doctype html><title>stub</title>",
      }),
    );

    // The node page.
    const pagePage = await context.newPage();
    await pagePage.goto(`${base}/view/${OWNER}/${REPO}/node/${NODE_ID}`);
    const pageHtml = await pagePage.content();
    check(
      "the node page links the task's session (criterion 2)",
      pageHtml.includes(`href="https://claude.ai/code/${SESSION}"`),
    );
    // A node's plan document lives in the coordinating project's own
    // tree (OWNER/REPO), never in `node.repository` (where the node's
    // work happens, FILE_OWNER/FILE_REPO here) — ./html.ts's
    // `blobUrl` is always called with the page's own `commit`.
    await checkOpensNewTab(
      pagePage,
      "node page: document link",
      `a[data-document="plan"]`,
      `https://github.com/${OWNER}/${REPO}/blob/`,
    );
    await checkOpensNewTab(
      pagePage,
      "node page: task's pull request link",
      `td a[href^="https://github.com/${FILE_OWNER}/${FILE_REPO}/pull/"]`,
      `https://github.com/${FILE_OWNER}/${FILE_REPO}/pull/`,
    );
    await pagePage.close();

    // The node panel, fetched beside the tree on selection.
    const panelPage = await context.newPage();
    await panelPage.goto(`${base}/view/${OWNER}/${REPO}?open=all`);
    await panelPage.click(`[data-select="${NODE_ID}"]`);
    await panelPage.waitForFunction(
      elementExists,
      `[data-node-panel-for="${NODE_ID}"]`,
      { timeout: 5_000 },
    );
    const panelHtml = await panelPage.content();
    check(
      "the panel links the task's session, on its latest iteration (criterion 2)",
      panelHtml.includes(`href="https://claude.ai/code/${SESSION}"`),
    );
    await checkOpensNewTab(
      panelPage,
      "panel: criteria document link",
      `[data-panel-criteria] a[data-document="plan"]`,
      `https://github.com/${OWNER}/${REPO}/blob/`,
    );
    await checkOpensNewTab(
      panelPage,
      "panel: pull request link",
      `[data-pull-request="${PR}"] a[href^="https://github.com/"]`,
      `https://github.com/${FILE_OWNER}/${FILE_REPO}/pull/`,
    );
    await panelPage.close();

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
