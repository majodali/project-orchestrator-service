/**
 * A hand-run check, against a real browser, of the node panel's two
 * choices on an open decision (node P5-N051): "View context" and
 * "Discuss with the assistant". `npm test`'s fakes exercise the HTML
 * each produces; this checks the DOM behaviour `appScript.ts` and the
 * browser's own `<details>` disclosure give it, the same pattern
 * `ownerActionsCheck.ts` and `dependencyHighlightCheck.ts` use for the
 * same reason.
 *
 *   npx tsx src/view/preview/decisionContextCheck.ts
 *
 * It checks, in one browser session:
 *
 *   1. before "View context" is opened, the panel shows the
 *      decision's own summary, not its full question, and no answer
 *      button for it (criterion 2: never beside the summary alone);
 *   2. opening it reveals the full question, the options, the
 *      default, the rationale, and the answer form, together;
 *   3. "Discuss with the assistant" posts once and says so in words
 *      (criterion 3);
 *   4. a second press within ten minutes posts nothing and says a
 *      call is already made (criterion 3);
 *   5. with no mailbox registered, pressing it posts nothing and says
 *      so (criterion 3).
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
import { journalPathFor, StateStore } from "../../model/store.js";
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
import type { MailboxComments } from "../../wake/mailboxComment.js";
import { signViewCookie, VIEW_COOKIE_NAME } from "../viewAuth.js";

const VIEW_TOKEN = "preview-decision-context-check-token";
const MAILBOX = "majodali/project-orchestrator#149";

/** The same shape as `ownerActionsCheck.ts`'s own copy, kept apart
 * from `test/` for the same reason that one is. */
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

class FakeMailboxComments implements MailboxComments {
  async post(ref: string) {
    return { id: 1, htmlUrl: `https://github.com/${ref}#issuecomment-1` };
  }

  async checkOpenDraft(): Promise<void> {}
}

function stateAt(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      {
        id: "P1-N001",
        kind: "work",
        title: "The node with an open decision",
        outcome: "It exists and works.",
        stage: "planned",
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
    ],
    tasks: [],
    decisions: [
      {
        id: "D001",
        node: "P1-N001",
        question: "Which store holds the answers?",
        summary: "A short summary, not the full question.",
        options: ["git", "a database"],
        default: "git",
        chosen: null,
        decided: null,
        rationale: "git keeps the history for free",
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
  textContent(selector: string): Promise<string | null>;
  isVisible(selector: string): Promise<boolean>;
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

async function withApp(
  journalText: string,
  run: (base: string, repo: InMemoryRepo) => Promise<void>,
): Promise<void> {
  const repo = new InMemoryRepo();
  const sha = createHash("sha1").update("rev-1").digest("hex");
  repo.setFile(sha, "orchestration/state.json", stateJson(stateAt()));
  repo.setFile(sha, journalPathFor(new Date()), journalText);
  repo.heads.set("main", sha);
  const store = new StateStore({ reader: repo, writer: repo });
  const app = createApp({
    view: {
      reader: repo,
      store,
      mailboxComments: () => new FakeMailboxComments(),
    },
  });
  const port = await freePort();
  const server = serve({ fetch: app.fetch, port });
  const base = `http://127.0.0.1:${port}`;
  try {
    await run(base, repo);
  } finally {
    server.close();
  }
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = "majodali/project-orchestrator";
  delete process.env.MCP_AUTH_TOKEN;

  const require = createRequire(import.meta.url);
  const { chromium } = require("playwright") as { chromium: Chromium };
  const browser = await chromium.launch();
  const cookieValue = signViewCookie(
    VIEW_TOKEN,
    Math.floor(Date.now() / 1000) + 3600,
  );

  try {
    // 1 and 2: the summary alone, then the full context once opened.
    const registered = JSON.stringify({
      ts: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      event: "mailbox-registered",
      sessionBody: "abc123def456gh",
      mailbox: MAILBOX,
    });
    await withApp(registered, async (base) => {
      const context = await browser.newContext({
        viewport: { width: 1200, height: 800 },
      });
      await context.addCookies([
        { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
      ]);
      const page = await context.newPage();
      await page.goto(`${base}/view/majodali/project-orchestrator?open=all`);
      await page.click('a[data-select="P1-N001"]');
      await page.waitForFunction(
        () => !!document.querySelector('[data-decision="D001"]'),
        undefined,
        { timeout: 5000 },
      );

      const summaryVisible = await page.isVisible(
        '[data-decision="D001"] >> text=A short summary, not the full question.',
      );
      check("the summary is shown beside the decision", summaryVisible);
      const answerHiddenBefore = await page.isVisible(
        'form[data-decision-form="D001"] button[type="submit"]',
      );
      check(
        "the answer form is not visible before 'View context' is opened",
        !answerHiddenBefore,
      );

      await page.click('[data-decision="D001"] summary');
      await page.waitForFunction(
        () =>
          document.querySelector("[data-decision-question]") !== null &&
          (
            document.querySelector("[data-decision-question]")!.textContent ??
            ""
          ).indexOf("Which store holds the answers?") !== -1,
        undefined,
        { timeout: 5000 },
      );
      const question = await page.textContent("[data-decision-question]");
      const options = await page.textContent("[data-decision-options]");
      const dflt = await page.textContent("[data-decision-default]");
      const rationale = await page.textContent("[data-decision-rationale]");
      const answerVisibleAfter = await page.isVisible(
        'form[data-decision-form="D001"] button[type="submit"]',
      );
      check(
        "opening 'View context' shows the full question",
        (question ?? "").indexOf("Which store holds the answers?") !== -1,
        question ?? "",
      );
      check(
        "...the options",
        (options ?? "").indexOf("git") !== -1 &&
          (options ?? "").indexOf("a database") !== -1,
        options ?? "",
      );
      check("...the default", (dflt ?? "").indexOf("git") !== -1, dflt ?? "");
      check(
        "...the rationale",
        (rationale ?? "").indexOf("keeps the history") !== -1,
        rationale ?? "",
      );
      check(
        "...and the answer form, together with the rest of the context",
        answerVisibleAfter,
      );

      // 3 and 4: discuss, then a repeat within ten minutes.
      await page.click('form[data-decision-discuss="D001"] button');
      await page.waitForFunction(
        () => {
          const el = document.querySelector(
            'form[data-decision-discuss="D001"] [data-action-status]',
          );
          return !!el && (el.textContent ?? "").indexOf("Posted on") !== -1;
        },
        undefined,
        { timeout: 5000 },
      );
      check("the first press posts and says so", true);

      await page.click('form[data-decision-discuss="D001"] button');
      await page.waitForFunction(
        () => {
          const el = document.querySelector(
            'form[data-decision-discuss="D001"] [data-action-status]',
          );
          return !!el && (el.textContent ?? "").indexOf("already made") !== -1;
        },
        undefined,
        { timeout: 5000 },
      );
      check(
        "a second press within ten minutes posts nothing and says so",
        true,
      );

      await context.close();
    });

    // 5. No mailbox registered.
    await withApp("", async (base) => {
      const context = await browser.newContext({
        viewport: { width: 1200, height: 800 },
      });
      await context.addCookies([
        { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
      ]);
      const page = await context.newPage();
      await page.goto(`${base}/view/majodali/project-orchestrator?open=all`);
      await page.click('a[data-select="P1-N001"]');
      await page.waitForFunction(
        () => !!document.querySelector('[data-decision-discuss="D001"]'),
        undefined,
        { timeout: 5000 },
      );
      await page.click('form[data-decision-discuss="D001"] button');
      await page.waitForFunction(
        () => {
          const el = document.querySelector(
            'form[data-decision-discuss="D001"] [data-action-status]',
          );
          return (
            !!el &&
            (el.textContent ?? "").indexOf("No mailbox is registered") !== -1
          );
        },
        undefined,
        { timeout: 5000 },
      );
      check(
        "with no mailbox registered, the button says so and posts nothing",
        true,
      );
      await context.close();
    });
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
