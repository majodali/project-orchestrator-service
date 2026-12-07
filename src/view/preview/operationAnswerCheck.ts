/**
 * A hand-run check of an operation's answer shown on the page (node
 * P5-N087), against a real browser — the same pattern
 * `ownerActionsCheck.ts` uses for "The owner's actions", and for the
 * same reason: this is DOM behaviour `appScript.ts` runs in a
 * browser, which `npm test`'s fakes never execute.
 *
 *   npx tsx src/view/preview/operationAnswerCheck.ts
 *
 * It starts `createApp()` on a free port over an in-memory repository
 * carrying one open `merge-watch-failed` report, with the
 * `rerun-failed-run` dispatcher stubbed, so the "Failed post-merge
 * checks" section shows a `Rerun run` button with no real GitHub
 * call. It checks, in one browser session:
 *
 *   1. a press of that button shows the operation's own answer beside
 *      the button and leaves the page in place — no navigation to the
 *      route's own JSON (criterion 2, the incident this node
 *      answers);
 *   2. with scripts disabled — the same case as a tap landing before
 *      the deferred script has attached its delegated submit listener
 *      — the same press answers a page a person can read, named by
 *      the operation's own message, with a way back, never the bare
 *      JSON document the incident showed (criterion 3).
 *
 * Exits non-zero naming the first check that failed; prints each
 * check's result otherwise.
 */

import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { createServer } from "node:net";

import { serve } from "@hono/node-server";

import { createApp } from "../../httpApp.js";
import { journalPathFor } from "../../model/store.js";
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
import type { RerunFailedRun } from "../../planRegister/rerunFailedRun.js";
import { signViewCookie, VIEW_COOKIE_NAME } from "../viewAuth.js";

const VIEW_TOKEN = "preview-operation-answer-check-token";
const OWNER = "majodali";
const REPO = "project-orchestrator";
const WATCH_REPO = "majodali/project-orchestrator-service";
const WATCH_SHA = "b".repeat(40);
const NODE_ID = "P1-N002";

/** The same shape as `test/support/view.ts`'s `FakeRepository`, kept
 * apart from `test/` for the reason `ownerActionsCheck.ts`'s own copy
 * gives. */
class InMemoryRepo implements CommitReader, GitWriter {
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

/** Never calls GitHub: the dispatcher this check stubs, so "Rerun
 * run" has something to start without a real App credential. */
class StubRerunFailedRun implements RerunFailedRun {
  async rerun(): Promise<{ status: number }> {
    return { status: 201 };
  }
}

function stateJson(): string {
  return (
    JSON.stringify(
      {
        schema: 0,
        project: `${OWNER}/${REPO}`,
        nodes: [
          {
            id: NODE_ID,
            kind: "work",
            title: "A node with a failed post-merge check",
            outcome: "It exists and works.",
            stage: "done",
            parent: null,
            repository: null,
            after: [],
            hold: null,
            start: "auto",
            nextStep: "execute",
            docs: { plan: null, spec: null },
            done: "2026-10-29",
            note: null,
          },
        ],
        tasks: [],
        decisions: [
          {
            id: "D100",
            node: NODE_ID,
            question:
              `Post-merge check failed: repository ${WATCH_REPO}, commit ${WATCH_SHA}, ` +
              `pull request ${WATCH_REPO}#9 merged, node ${NODE_ID} completed. ` +
              `Failing: CI (https://github.com/${WATCH_REPO}/actions/runs/9). ` +
              "That commit is still the default branch's head.",
            default: "rerun the failed run",
            options: [],
            chosen: null,
            decided: null,
            standing: false,
            rationale: null,
            answeredBy: null,
            ownerWords: null,
            replaces: null,
            replacedBy: null,
            source: null,
            parked: false,
          },
        ],
      },
      null,
      2,
    ) + "\n"
  );
}

function journalText(): string {
  return [
    JSON.stringify({
      event: "merge-watch",
      ts: "2026-10-29T10:00:00Z",
      repository: WATCH_REPO,
      sha: WATCH_SHA,
      pr: `${WATCH_REPO}#9`,
      node: NODE_ID,
      task: null,
      session: null,
    }),
    JSON.stringify({
      event: "merge-watch-failed",
      ts: "2026-10-29T10:05:00Z",
      repository: WATCH_REPO,
      sha: WATCH_SHA,
      decision: "D100",
      failing: [
        {
          name: "CI",
          detailsUrl: `https://github.com/${WATCH_REPO}/actions/runs/9/job/99`,
        },
      ],
    }),
  ]
    .map((l) => `${l}\n`)
    .join("");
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
  textContent(selector: string): Promise<string | null>;
  content(): Promise<string>;
  url(): string;
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
}

declare const document: {
  querySelector(selector: string): { textContent: string | null } | null;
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
  delete process.env.MCP_AUTH_TOKEN;

  const NOW = new Date("2026-10-30T12:00:00.000Z");
  const repo = new InMemoryRepo();
  const sha = createHash("sha1").update("rev-1").digest("hex");
  repo.setFile(sha, "orchestration/state.json", stateJson());
  repo.setFile(sha, journalPathFor(NOW), journalText());
  repo.heads.set("main", sha);

  const app = createApp({
    view: {
      reader: repo,
      writer: repo,
      now: () => NOW,
      rerunFailedRun: () => new StubRerunFailedRun(),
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
      Math.floor(NOW.getTime() / 1000) + 3600,
    );

    // 1. The press of "Rerun run" in the "Failed post-merge checks"
    // section shows the answer beside the button and leaves the page
    // in place (criterion 2).
    {
      const context = await browser.newContext({
        viewport: { width: 400, height: 800 },
      });
      await context.addCookies([
        { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
      ]);
      const page = await context.newPage();
      const res = await page.goto(`${base}/view/${OWNER}/${REPO}`);
      check(
        "the tree page renders with the Failed post-merge checks section",
        res?.status() === 200,
        `status=${res?.status()}`,
      );

      await page.click(
        'section[data-merge-watch-failures] form.operate button[type="submit"]',
      );
      await page.waitForFunction(
        () => {
          const el = document.querySelector(
            "section[data-merge-watch-failures] form.operate [data-action-status]",
          );
          return !!el && (el.textContent ?? "").indexOf("Restarting") !== -1;
        },
        undefined,
        { timeout: 5000 },
      );
      const status = await page.textContent(
        "section[data-merge-watch-failures] form.operate [data-action-status]",
      );
      check(
        "the operation's own message shows beside the button",
        !!status && status.indexOf("Restarting run 9") !== -1,
        status ?? "",
      );
      check(
        "the page itself was never replaced by the route's JSON",
        page.url() === `${base}/view/${OWNER}/${REPO}`,
        page.url(),
      );
      const html = await page.content();
      check(
        "the page's own markup still surrounds the message: no bare JSON document",
        html.indexOf("<h1") !== -1 && html.indexOf('{"operation":') === -1,
      );

      await context.close();
    }

    // 2. With scripts disabled — standing in for a tap landing before
    // the deferred script has attached its listener — the same press
    // answers a readable page, not JSON (criterion 3).
    {
      const context = await browser.newContext({
        viewport: { width: 400, height: 800 },
        javaScriptEnabled: false,
      });
      await context.addCookies([
        { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
      ]);
      const page = await context.newPage();
      await page.goto(`${base}/view/${OWNER}/${REPO}`);

      await page.click(
        'section[data-merge-watch-failures] form.operate button[type="submit"]',
      );
      const html = await page.content();
      check(
        "a plain form submission answers a page a person can read, not JSON",
        html.indexOf("<h1") !== -1 &&
          html.indexOf("Restarting run 9") !== -1 &&
          html.indexOf('{"operation":') === -1,
        html.slice(0, 200),
      );
      check(
        "that page carries a way back",
        /href="[^"]*\/node\/P1-N002"/.test(html),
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
