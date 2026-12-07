/**
 * A hand-run check of a node's showcase (node P5-N056), against a
 * real browser — the same pattern `projectSelectCheck.ts` and
 * `ownerActionsCheck.ts` use: a link opened in a new tab, and a
 * sandboxed document's own access to cookies and `fetch`, are browser
 * behaviour `npm test`'s fakes never execute.
 *
 *   npx tsx src/view/preview/showcaseCheck.ts
 *
 * It starts `createApp()` on a free port over an in-memory repository
 * carrying one node with a closed task whose showcase lists a picture
 * and an HTML report (criteria 1 and 2), and checks, from the node
 * panel:
 *
 *   1. the picture opens, in a new tab, served as `image/png`
 *      (criterion 2);
 *   2. the report opens, in a new tab, served as `text/html`, with a
 *      sibling picture it links to by a relative reference resolving
 *      and loading (criterion 4);
 *   3. inside that sandboxed tab, reading `document.cookie` answers
 *      empty or throws, and a `fetch` to a view route itself fails —
 *      proof a script in the file cannot read the view cookie or
 *      call a view route (criterion 3).
 *
 * Exits non-zero naming the first check that failed; prints each
 * check's result otherwise.
 */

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
import type {
  ChangedFile,
  PullRequestState,
  PullRequests,
  RulesEvaluation,
} from "../../planRegister/pullRequests.js";
import type { ShowcaseFileReader } from "../../planRegister/showcaseFiles.js";
import { ShowcaseFileNotFoundError } from "../../planRegister/showcaseFiles.js";
import { signViewCookie, VIEW_COOKIE_NAME } from "../viewAuth.js";

const VIEW_TOKEN = "preview-showcase-check-token";
const OWNER = "majodali";
const REPO = "project-orchestrator";
const FILE_OWNER = "majodali";
const FILE_REPO = "project-orchestrator-service";
const PR = `${FILE_OWNER}/${FILE_REPO}#204`;
const HEAD_SHA = "e".repeat(40);
const PICTURE_PATH = "docs/plans/p5-n050/layout.png";
const REPORT_PATH = "docs/plans/p5-n050/report.html";

/** The same shape as `test/support/view.ts`'s `FakeRepository`, kept
 * apart from `test/` so this script does not import test-only code
 * into the preview path (the other checks' own `InMemoryRepo`, each
 * copied rather than shared, for the same reason). */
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

/** A fixed, open pull request: this check reads no merge commit. */
class FixedPullRequests implements PullRequests {
  async get(ref: string): Promise<PullRequestState> {
    return {
      ref,
      open: true,
      merged: false,
      draft: false,
      mergeable: true,
      mergeableState: "clean",
      headSha: HEAD_SHA,
      baseRef: "main",
      mergeCommitSha: null,
    };
  }

  async merge(): Promise<{ sha: string }> {
    throw new Error("not used by this check");
  }

  async create(): Promise<string> {
    throw new Error("not used by this check");
  }

  async rulesForBranch(): Promise<RulesEvaluation> {
    throw new Error("not used by this check");
  }

  async changedFiles(): Promise<ChangedFile[]> {
    throw new Error("not used by this check");
  }

  async defaultBranch(): Promise<string> {
    throw new Error("not used by this check");
  }

  async comment(): Promise<void> {
    throw new Error("not used by this check");
  }

  async close(): Promise<void> {
    throw new Error("not used by this check");
  }
}

/** Raw bytes by `owner/repo@sha:path`, binary-safe — never decoded as
 * text, the reason this check exists apart from `CommitReader`'s own
 * fakes (showcaseFiles.ts's own doc comment). */
class InMemoryShowcaseFiles implements ShowcaseFileReader {
  readonly files = new Map<string, Buffer>();

  private key(owner: string, repo: string, sha: string, path: string): string {
    return `${owner}/${repo}@${sha}:${path}`;
  }

  set(
    owner: string,
    repo: string,
    sha: string,
    path: string,
    content: string | Buffer,
  ): void {
    this.files.set(
      this.key(owner, repo, sha, path),
      typeof content === "string" ? Buffer.from(content) : content,
    );
  }

  async statFile(owner: string, repo: string, sha: string, path: string) {
    const buf = this.files.get(this.key(owner, repo, sha, path));
    if (!buf) throw new ShowcaseFileNotFoundError(owner, repo, path, sha);
    return { size: buf.length };
  }

  async readFile(
    owner: string,
    repo: string,
    sha: string,
    path: string,
    maxBytes: number,
  ): Promise<Buffer> {
    const stat = await this.statFile(owner, repo, sha, path);
    if (stat.size > maxBytes) throw new Error(`${path} is over the bound`);
    return this.files.get(this.key(owner, repo, sha, path))!;
  }
}

function stateAt(): State {
  return {
    schema: 0,
    project: `${OWNER}/${REPO}`,
    nodes: [
      {
        id: "P1-N001",
        kind: "work",
        title: "The node this check opens a showcase from",
        outcome: "It exists and works.",
        stage: "verifying",
        parent: null,
        repository: `${FILE_OWNER}/${FILE_REPO}`,
        after: [],
        hold: null,
        start: "auto",
        nextStep: "execute",
        docs: { plan: null, spec: null },
        done: null,
        note: null,
      },
    ],
    tasks: [
      {
        id: "T900",
        node: "P1-N001",
        step: "execute",
        status: "closed",
        role: "implementer",
        model: null,
        session: null,
        tokens: { in: null, out: null },
        opened: "2026-12-01T00:00:00Z",
        closed: "2026-12-01T01:00:00Z",
        base: null,
        ref: HEAD_SHA,
        pr: PR,
        summary: "Built it, with a showcase.",
        notes: null,
        showcase: [
          { title: "Layout", path: PICTURE_PATH },
          { title: "Report", path: REPORT_PATH, report: true },
        ],
      },
    ],
    decisions: [],
  };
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
  waitForSelector(
    selector: string,
    options?: { timeout?: number },
  ): Promise<unknown>;
  waitForLoadState(state?: string): Promise<void>;
  /** The page a `target="_blank"` link opens, since `rel="noopener"`
   * leaves it no `window.opener` to find any other way (Playwright's
   * documented pattern for exactly this, more reliable here than the
   * context-level `"page"` event). */
  waitForEvent(event: "popup", options?: { timeout?: number }): Promise<Page>;
  /** A real function, run in the page over CDP: a *string* here would
   * be parsed by the page's own `eval`, which the sandboxed report's
   * own CSP (`sandbox allow-scripts`, no `'unsafe-eval'` granted) may
   * refuse. */
  evaluate<T, A = undefined>(
    fn: (arg: A) => T | Promise<T>,
    arg?: A,
  ): Promise<T>;
  url(): string;
}

/** Ambient, browser-side only: every `page.evaluate` callback below
 * runs inside the page over CDP, never in this process, but this file
 * is checked against Node's lib (no DOM), so these are declared
 * loosely here rather than by adding the DOM lib to the whole project
 * for one script (the other preview checks' own doc comment on this,
 * e.g. attentionPatchCheck.ts). */
interface AmbientImage {
  complete: boolean;
  naturalWidth: number;
  addEventListener(type: "load" | "error", listener: () => void): void;
}
declare const document: {
  contentType: string;
  cookie: string;
  querySelector(selector: "img"): AmbientImage | null;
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

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = `${OWNER}/${REPO}`;
  delete process.env.MCP_PROJECTS;
  delete process.env.MCP_AUTH_TOKEN;

  const repo = new InMemoryRepo();
  const sha = "a".repeat(40);
  repo.setFile(sha, "orchestration/state.json", JSON.stringify(stateAt()));
  repo.heads.set("main", sha);

  const showcaseFiles = new InMemoryShowcaseFiles();
  showcaseFiles.set(
    FILE_OWNER,
    FILE_REPO,
    HEAD_SHA,
    PICTURE_PATH,
    // A 1x1 transparent PNG, so a real browser renders it as an image
    // rather than failing to decode it.
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  );
  showcaseFiles.set(
    FILE_OWNER,
    FILE_REPO,
    HEAD_SHA,
    REPORT_PATH,
    "<!doctype html><html><body>" +
      '<img src="layout.png" alt="the sibling picture">' +
      "<script>window.__showcaseCheck = true;</script>" +
      "</body></html>",
  );

  const app = createApp({
    view: {
      projects: [{ owner: repo.owner, repo: repo.repo, reader: repo }],
      pullRequests: new FixedPullRequests(),
      showcaseFiles,
    },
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
    const page = await context.newPage();
    await page.goto(`${base}/view/${OWNER}/${REPO}?open=all`);
    await page.click('a[data-select="P1-N001"]');
    await page.waitForSelector("[data-panel-showcase]", { timeout: 5_000 });
    // The showcase section is a `<details>`, folded shut by default
    // since node P5-N069: open it before the links inside are
    // clickable.
    await page.click("[data-panel-showcase] summary");

    // 1. The picture opens, in a new tab, served as `image/png`
    // (criterion 2).
    {
      const [picturePage] = await Promise.all([
        page.waitForEvent("popup"),
        page.click(
          '[data-panel-showcase] li[data-showcase-entry$="layout.png"] a',
        ),
      ]);
      await picturePage.waitForLoadState("load");
      const contentType = await picturePage.evaluate(
        () => document.contentType,
        "",
      );
      check(
        "the picture opens in a new tab as image/png",
        contentType === "image/png",
        contentType,
      );
    }

    // 2 & 3. The report opens, in a new tab, served as `text/html`,
    // with its sibling picture loading by a relative reference
    // (criterion 4); inside it, no cookie and no view route
    // (criterion 3).
    {
      const [reportPage] = await Promise.all([
        page.waitForEvent("popup"),
        page.click(
          '[data-panel-showcase] li[data-showcase-entry$="report.html"] a',
        ),
      ]);
      await reportPage.waitForLoadState("load");
      const contentType = await reportPage.evaluate(
        () => document.contentType,
        "",
      );
      check(
        "the report opens in a new tab as text/html",
        contentType === "text/html",
        contentType,
      );
      const imageLoaded = await reportPage.evaluate(
        () =>
          new Promise<boolean>((resolve) => {
            const img = document.querySelector("img");
            if (!img) return resolve(false);
            if (img.complete) return resolve(img.naturalWidth > 0);
            img.addEventListener("load", () => resolve(true));
            img.addEventListener("error", () => resolve(false));
          }),
        "",
      );
      check(
        "its sibling picture, linked by a relative reference, loads (criterion 4)",
        imageLoaded,
      );
      // An opaque-origin (sandboxed) document throws reading its own
      // `document.cookie` in Chromium, rather than answering empty;
      // either is proof it cannot read the view's cookie.
      const cookie = await reportPage.evaluate(() => {
        try {
          return document.cookie;
        } catch {
          return "<threw>";
        }
      }, "");
      check(
        "a script in it cannot read the view cookie (criterion 3)",
        cookie === "" || cookie === "<threw>",
        JSON.stringify(cookie),
      );
      const fetchResult = await reportPage.evaluate(async (url) => {
        try {
          const res = await fetch(url, { credentials: "include" });
          return `reached it: status ${res.status}`;
        } catch (err) {
          return `failed: ${err instanceof Error ? err.message : String(err)}`;
        }
      }, `${base}/view/${OWNER}/${REPO}`);
      check(
        "a script in it cannot call a view route (criterion 3)",
        fetchResult.startsWith("failed"),
        fetchResult,
      );
    }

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
