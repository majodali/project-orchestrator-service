/**
 * A hand-run check of the "next node that needs you" control (node
 * P5-N019, X2 of the specification of P5-N003), against a real
 * browser — the same pattern `ownerActionsCheck.ts` and
 * `selfUpdateCheck.ts` use, and for the same reason: this is DOM
 * behaviour `appScript.ts` runs in a browser, which `npm test`'s fakes
 * never execute.
 *
 *   npx tsx src/view/preview/nextAttentionCheck.ts
 *
 * It starts `createApp()` on a free port over an in-memory repository
 * and checks, in one browser session, over a tree with one deeply
 * nested gated node (P1-N003, two levels under a root) and one gated
 * root (P1-N004):
 *
 *   1. loaded at `?open=roots` (everything but the roots folded), a
 *      click opens every `<details>` ancestor of the first node that
 *      needs the owner in tree order, selects it (the panel shows it)
 *      and the row is visible;
 *   2. a second click moves to the next node that needs the owner
 *      after the one selected, in tree order;
 *   3. a third click wraps back around to the first;
 *   4. with nothing left needing the owner, the control is disabled
 *      and a click does nothing.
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

const VIEW_TOKEN = "preview-next-attention-check-token";

/** The same shape as `test/support/view.ts`'s `FakeRepository`, kept
 * apart from `test/` (`ownerActionsCheck.ts`'s `InMemoryRepo`, copied
 * for the same reason it is not shared with `test/` or that script). */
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

/** A deeply nested gated node (two levels under a root) and a second,
 * gated root: enough for tree order, unfolding and wraparound to each
 * mean something. */
function stateAt(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      {
        id: "P1-N001",
        kind: "work",
        title: "The root with nested work",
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
        title: "A middle node, two levels up from the gated one",
        outcome: "It exists and works.",
        stage: "broken-down",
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
        title: "A deeply nested gated node",
        outcome: "It exists and works.",
        stage: "planned",
        parent: "P1-N002",
        repository: null,
        after: [],
        hold: { kind: "gated", reason: "deep review" },
        start: "auto",
        nextStep: "execute",
        docs: { plan: null, spec: null },
        done: null,
        note: null,
      },
      {
        id: "P1-N004",
        kind: "work",
        title: "A second root needing approval",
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

function quietStateAt(): State {
  const state = stateAt();
  state.nodes.find((n) => n.id === "P1-N003")!.hold = null;
  state.nodes.find((n) => n.id === "P1-N004")!.start = "auto";
  return state;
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
  isVisible(selector: string): Promise<boolean>;
  isDisabled(selector: string): Promise<boolean>;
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
interface AmbientElement {
  getAttribute(name: string): string | null;
  tagName: string;
  open?: boolean;
  parentElement: AmbientElement | null;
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

async function selectedId(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const panel = document.querySelector("[data-node-panel]");
    return panel ? panel.getAttribute("data-selected") : null;
  });
}

async function detailsOpen(page: Page, nodeId: string): Promise<boolean> {
  return page.evaluate((id: string) => {
    const el = document.querySelector(`li[data-node="${id}"]`);
    let p = el ? el.parentElement : null;
    while (p) {
      if (p.tagName === "DETAILS" && !p.open) return false;
      p = p.parentElement;
    }
    return true;
  }, nodeId);
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = "majodali/project-orchestrator";
  delete process.env.MCP_AUTH_TOKEN;

  const repo = new InMemoryRepo();
  const sha = createHash("sha1").update("rev-1").digest("hex");
  repo.setFile(sha, "orchestration/state.json", stateJson(stateAt()));
  repo.heads.set("main", sha);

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

    // 1 to 3: tree order, unfolding and wraparound.
    {
      const context = await browser.newContext({
        viewport: { width: 1200, height: 800 },
      });
      await context.addCookies([
        { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
      ]);
      const page = await context.newPage();
      // Everything but the roots folded, so the control's own
      // unfolding, not the server's default, is what is checked.
      await page.goto(`${base}/view/majodali/project-orchestrator?open=roots`);
      check(
        "the control is present and enabled: something needs the owner",
        !(await page.isDisabled("[data-next-attention]")),
      );

      await page.click("[data-next-attention]");
      await page.waitForFunction(
        () => {
          const panel = document.querySelector("[data-node-panel]");
          return !!panel && panel.getAttribute("data-selected") === "P1-N003";
        },
        undefined,
        { timeout: 5000 },
      );
      check(
        "the first click selects the first attention node in tree order, the deeply nested one",
        (await selectedId(page)) === "P1-N003",
      );
      check(
        "its path is unfolded: every ancestor's <details> is open",
        await detailsOpen(page, "P1-N003"),
      );
      check(
        "the selected row is visible",
        await page.isVisible('li[data-node="P1-N003"]'),
      );

      await page.click("[data-next-attention]");
      await page.waitForFunction(
        () => {
          const panel = document.querySelector("[data-node-panel]");
          return !!panel && panel.getAttribute("data-selected") === "P1-N004";
        },
        undefined,
        { timeout: 5000 },
      );
      check(
        "a second click moves to the next attention node after the one selected",
        (await selectedId(page)) === "P1-N004",
      );

      await page.click("[data-next-attention]");
      await page.waitForFunction(
        () => {
          const panel = document.querySelector("[data-node-panel]");
          return !!panel && panel.getAttribute("data-selected") === "P1-N003";
        },
        undefined,
        { timeout: 5000 },
      );
      check(
        "a third click wraps back around to the first",
        (await selectedId(page)) === "P1-N003",
      );

      await context.close();
    }

    // 4. Disabled when nothing needs the owner.
    {
      const repo2 = new InMemoryRepo();
      const sha2 = createHash("sha1").update("rev-2").digest("hex");
      repo2.setFile(
        sha2,
        "orchestration/state.json",
        stateJson(quietStateAt()),
      );
      repo2.heads.set("main", sha2);
      const store2 = new StateStore({ reader: repo2, writer: repo2 });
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
      await page.goto(`${base2}/view/majodali/project-orchestrator`);
      check(
        "the control is disabled when nothing needs the owner",
        await page.isDisabled("[data-next-attention]"),
      );
      await context.close();
      server2.close();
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
