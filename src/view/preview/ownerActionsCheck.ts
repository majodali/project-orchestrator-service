/**
 * A hand-run check of the view's immediate feedback on the owner's own
 * actions (node P5-N002, "The owner's actions"), against a real
 * browser — the same pattern `selfUpdateCheck.ts` uses for section 3,
 * and for the same reason: this is DOM behaviour `appScript.ts` runs
 * in a browser, which `npm test`'s fakes never execute.
 *
 *   npx tsx src/view/preview/ownerActionsCheck.ts
 *
 * It starts `createApp()` on a free port over an in-memory repository
 * and a `StateStore` this script can make slow or make fail on
 * command, so it can observe the page between a click and the
 * answer. It checks, in one browser session:
 *
 *   1. between the click and the answer, the pressed button is
 *      disabled and says so, the page's other action button is
 *      disabled too, and the cause is stated in words (criterion 7);
 *   2. a second click while the first is pending sends no second
 *      request (criterion 8);
 *   3. a refused write (the store throws `WriteRefusedError`) shows
 *      the refusal in words, restores the button, and keeps the
 *      owner's typed note so they can try again (criterion 9);
 *   4. with scripts disabled, a node action form still posts and
 *      still commits (criterion 10, mirroring `selfUpdateCheck.ts`'s
 *      check 3 for a decision form); since node P5-N021 (X4 of the
 *      specification of P5-N003) the answer is the write's own JSON,
 *      not a page to read — "what is dropped is the obligation to
 *      work without the takeover" — so this no longer checks for a
 *      committed page, only that the write itself still reaches the
 *      store.
 *
 * Not checked here: the real 15-second `ACTION_TIMEOUT_MS` abort path
 * (`appScript.ts`) shares its wording and its recovery with the
 * refusal checked by (3), and waiting out a real 15 seconds in a
 * hand-run script did not seem worth the time; read the script before
 * trusting that the two paths stay in sync.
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
import {
  StateStore,
  WriteRefusedError,
  type WriteEvent,
  type WriteResult,
} from "../../model/store.js";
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

const VIEW_TOKEN = "preview-owner-actions-check-token";

/** The same shape as `test/support/view.ts`'s `FakeRepository`, kept
 * apart from `test/` so this script does not import test-only code
 * into the preview path (`selfUpdateCheck.ts`'s `InMemoryRepo`, copied
 * rather than shared across two scripts for the same reason it is not
 * shared with `test/`). */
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A store whose one write this script is checking can be slowed down
 * (to watch the page mid-flight) or made to refuse once (to watch the
 * recovery), without touching `appScript.ts` or the routes at all. */
class ControllableStore extends StateStore {
  delayMs = 0;
  refuseNext = false;
  writeCalls = 0;

  override async write(
    message: string,
    mutate: (state: State, context: { baseSha: string }) => WriteEvent,
    step?: (state: State, context: { baseSha: string }) => Promise<void> | void,
  ): Promise<WriteResult> {
    this.writeCalls += 1;
    if (this.delayMs > 0) await sleep(this.delayMs);
    if (this.refuseNext) {
      this.refuseNext = false;
      throw new WriteRefusedError([
        {
          severity: "violation",
          invariant: 3,
          subject: "P1-N001",
          message: "a deliberate refusal for this check",
        },
      ]);
    }
    return super.write(message, mutate, step);
  }
}

/** A held node whose start also waits for approval, so its own page
 * offers two independent actions (lift-hold and approve-start) at
 * once: enough for "the form's other buttons are disabled too"
 * (criterion 7) to mean something now that the tree page carries no
 * action forms of its own (node P5-N019, X2) and every action lives on
 * the node that offers it — its own page, or its panel. A second,
 * unrelated node is kept for check 4's independent, scripts-disabled
 * run. */
function stateAt(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      {
        id: "P1-N001",
        kind: "work",
        title: "The node this check lifts the hold on",
        outcome: "It exists and works.",
        stage: "planned",
        parent: null,
        repository: null,
        after: [],
        hold: { kind: "gated", reason: "owner review" },
        start: "approve",
        nextStep: "execute",
        docs: { plan: null, spec: null },
        done: null,
        note: null,
      },
      {
        id: "P1-N002",
        kind: "work",
        title: "A second, unrelated node",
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
  fill(selector: string, value: string): Promise<void>;
  click(selector: string): Promise<void>;
  textContent(selector: string): Promise<string | null>;
  isVisible(selector: string): Promise<boolean>;
  isDisabled(selector: string): Promise<boolean>;
  inputValue(selector: string): Promise<string>;
  url(): string;
  waitForURL(
    url: string | RegExp,
    options?: { timeout?: number },
  ): Promise<void>;
  /** A real function, run in the page over CDP: a *string* here would
   * be parsed by the page's own `eval`, which the strict CSP this
   * node adds (`script-src 'self'`, no `'unsafe-eval'`) refuses. */
  evaluate<T>(fn: (arg: never) => T): Promise<T>;
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
}

/** Ambient, browser-side only, as `selfUpdateCheck.ts` declares its
 * own for the same reason: every `evaluate`/`waitForFunction` callback
 * below runs inside the page over CDP, never in this process, but
 * this file is checked against Node's lib (no DOM). `requestSubmit`
 * dispatches a real, cancelable `submit` event without Playwright's
 * own actionability wait for a disabled button getting in the way —
 * exactly the "second click or second submit" criterion 8 asks
 * about. */
declare const document: {
  querySelector(selector: string): {
    requestSubmit(): void;
    getAttribute(name: string): string | null;
  } | null;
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
  process.env.MCP_PROJECT = "majodali/project-orchestrator";
  delete process.env.MCP_AUTH_TOKEN;

  const repo = new InMemoryRepo();
  const sha = createHash("sha1").update("rev-1").digest("hex");
  repo.setFile(sha, "orchestration/state.json", stateJson(stateAt()));
  repo.heads.set("main", sha);

  const store = new ControllableStore({ reader: repo, writer: repo });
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

    // 1 and 2: the state between the click and the answer, and a
    // second click sending nothing (criteria 7 and 8).
    {
      const context = await browser.newContext({
        viewport: { width: 1200, height: 800 },
      });
      await context.addCookies([
        { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
      ]);
      const page = await context.newPage();
      // P1-N001 is held and its start also waits for approval, so its
      // own page carries two different forms at once (the tree page
      // carries none of its own since node P5-N019, X2): this is where
      // "the form's other buttons are disabled too" (criterion 7)
      // means something.
      await page.goto(`${base}/view/node/P1-N001`);

      store.delayMs = 1500;
      store.writeCalls = 0;
      // Dispatched directly rather than with two `page.click()`s: a
      // real click on the now-disabled button would make Playwright's
      // own actionability wait hang until the write finishes, which
      // would defeat the point of sending the second one while the
      // first is still pending. `requestSubmit()` fires the same
      // `submit` event this check's button click does, synchronously,
      // so both land before the first's `fetch` has a chance to settle.
      await page.evaluate(() => {
        document
          .querySelector('form[data-node-action="lift-hold"]')!
          .requestSubmit();
      });
      await page.evaluate(() => {
        document
          .querySelector('form[data-node-action="lift-hold"]')!
          .requestSubmit();
      });

      // Still in flight (the delay has not elapsed): both buttons on
      // the page are disabled, the pressed one says so, and the page
      // states the cause in words.
      const pressedDisabled = await page.isDisabled(
        'form[data-node-action="lift-hold"] button[type="submit"]',
      );
      const pressedLabel = await page.textContent(
        'form[data-node-action="lift-hold"] button[type="submit"]',
      );
      const otherDisabled = await page.isDisabled(
        'form[data-node-action="approve-start"] button[type="submit"]',
      );
      const status = await page.textContent(
        'form[data-node-action="lift-hold"] [data-action-status]',
      );
      check(
        "the pressed button is disabled while the write is in flight",
        pressedDisabled,
      );
      check(
        "the pressed button says it is sending",
        (pressedLabel ?? "").indexOf("Sending") !== -1,
        pressedLabel ?? "",
      );
      check("the page's other action button is disabled too", otherDisabled);
      check(
        "the page states the cause in words, not by a spinner alone",
        !!status && status.indexOf("waiting") !== -1,
        status ?? "",
      );

      // The write completes, the hold is lifted, and the body is
      // replaced with the page that no longer offers lift-hold; the
      // node's own start still waits for approval, so its own
      // approve-start form stays — this checks the replaced page, not
      // an empty one.
      await page.waitForFunction(
        () => !document.querySelector('[data-node-action="lift-hold"]'),
        undefined,
        { timeout: 5000 },
      );
      check(
        "the second submit sent no second request: one write ran",
        store.writeCalls === 1,
        `writeCalls=${store.writeCalls}`,
      );

      await context.close();
    }

    // 3. A refused write shows the refusal in words, restores the
    // button, and keeps the owner's typed note (criterion 9).
    {
      const repo2 = new InMemoryRepo();
      const sha2 = createHash("sha1").update("rev-2").digest("hex");
      repo2.setFile(sha2, "orchestration/state.json", stateJson(stateAt()));
      repo2.heads.set("main", sha2);
      const store2 = new ControllableStore({ reader: repo2, writer: repo2 });
      const app2 = createApp({ view: { reader: repo2, store: store2 } });
      const port2 = await freePort();
      const server2 = serve({ fetch: app2.fetch, port: port2 });
      const base2 = `http://127.0.0.1:${port2}`;
      const context = await browser.newContext({
        viewport: { width: 1200, height: 800 },
      });
      await context.addCookies([
        { name: VIEW_COOKIE_NAME, value: cookieValue, url: base2 },
      ]);
      const page = await context.newPage();
      await page.goto(`${base2}/view/node/P1-N001`);

      store2.refuseNext = true;
      await page.fill(
        'form[data-node-action="lift-hold"] input[name="note"]',
        "plan reviewed",
      );
      await page.click(
        'form[data-node-action="lift-hold"] button[type="submit"]',
      );
      await page.waitForFunction(
        () => {
          const el = document.querySelector(
            'form[data-node-action="lift-hold"] [data-action-status]',
          );
          return !!el && el.getAttribute("data-action-status") === "error";
        },
        undefined,
        { timeout: 5000 },
      );
      const errorText = await page.textContent(
        'form[data-node-action="lift-hold"] [data-action-status]',
      );
      const restoredLabel = await page.textContent(
        'form[data-node-action="lift-hold"] button[type="submit"]',
      );
      const stillEnabled = !(await page.isDisabled(
        'form[data-node-action="lift-hold"] button[type="submit"]',
      ));
      const keptNote = await page.inputValue(
        'form[data-node-action="lift-hold"] input[name="note"]',
      );
      check(
        "a refused write says so in words",
        !!errorText &&
          errorText.toLowerCase().indexOf("deliberate refusal") !== -1,
        errorText ?? "",
      );
      check(
        'the button\'s label is restored, not left reading "Sending…"',
        (restoredLabel ?? "").indexOf("Sending") === -1,
        restoredLabel ?? "",
      );
      check(
        "the button is enabled again: the owner can try again",
        stillEnabled,
      );
      check(
        "the owner's typed note is kept",
        keptNote === "plan reviewed",
        keptNote,
      );

      await context.close();
      server2.close();
    }

    // 4. With scripts disabled, a node action form still posts and
    // commits (criterion 10); since node P5-N021 (X4) the answer is
    // the write's own JSON, not a page carrying `[data-committed]`,
    // so this checks the write itself (the branch's head commit moves),
    // not a banner the browser has no script to show.
    {
      const context = await browser.newContext({
        viewport: { width: 1200, height: 800 },
        javaScriptEnabled: false,
      });
      await context.addCookies([
        { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
      ]);
      const page = await context.newPage();
      const res = await page.goto(`${base}/view/node/P1-N002`);
      check(
        "the page renders with scripts disabled",
        res?.status() === 200,
        `status=${res?.status()}`,
      );
      const before = repo.heads.get("main");
      await page.click(
        'form[data-node-action="approve-start"] button[type="submit"]',
      );
      await page.waitForURL(
        `${base}/view/majodali/project-orchestrator/node/P1-N002/action`,
      );
      check(
        "a node action form still posts and commits with scripts disabled",
        repo.heads.get("main") !== before,
        `head moved: ${repo.heads.get("main") !== before}`,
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
