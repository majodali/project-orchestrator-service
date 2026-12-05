/**
 * A hand-run check of the node panel's iterations (node P5-N057,
 * criterion 6's browser check), against a real browser.
 * `test/viewNodePanel.test.ts` covers the HTML the server renders;
 * this is the one part that needs a DOM — whether an earlier
 * iteration, folded behind a `<details>`, is really hidden until the
 * owner opens it — the same reason `pullRequestCheckStateCheck.ts`
 * and `dependencyHighlightCheck.ts` are hand-run scripts too.
 *
 *   npx tsx src/view/preview/iterationFoldCheck.ts
 *
 * Serves one node with two iterations — the first failed verification
 * (rework followed), the second met every criterion — then in one
 * browser session: selects the node, waits for its panel, checks the
 * latest iteration (the second) is open with its own detail, checks
 * the first iteration's folded line is in the page but not visible,
 * opens the Tasks section itself (folded shut by the redesigned panel,
 * P5-N069) and then the earlier-iterations fold nested inside it, and
 * checks the first iteration becomes visible.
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

const VIEW_TOKEN = "preview-iteration-fold-check-token";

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

/** One node, done, worked over two iterations: the first execute
 * closed, its check child's verify found a criterion unmet, the
 * rework's execute closed and its verify found every criterion met. */
function stateAt(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      {
        id: "P9-N001",
        kind: "work",
        title: "The node this check reads two iterations on",
        outcome: "It exists and works.",
        stage: "done",
        parent: null,
        repository: null,
        after: [],
        hold: null,
        start: "auto",
        nextStep: "execute",
        docs: { plan: null, spec: null },
        done: "2026-12-02",
        note: null,
      },
      {
        id: "P9-N002",
        kind: "check",
        title: "Verification of the node this check reads",
        outcome: null,
        stage: "done",
        parent: "P9-N001",
        repository: null,
        after: [],
        hold: null,
        start: "auto",
        nextStep: "execute",
        docs: { plan: null, spec: null },
        done: "2026-12-02",
        note: null,
      },
    ],
    tasks: [
      {
        id: "T001",
        node: "P9-N001",
        step: "execute",
        status: "closed",
        role: "implementer",
        model: "recorded-model",
        session: null,
        tokens: { in: null, out: null },
        opened: "2026-12-01T10:00:00Z",
        closed: "2026-12-01T11:00:00Z",
        base: null,
        ref: "abc1234",
        pr: null,
        summary: "The first iteration's work.",
        notes: null,
      },
      {
        id: "T002",
        node: "P9-N002",
        step: "verify",
        status: "blocked",
        role: "reviewer",
        model: "recorded-model",
        session: null,
        tokens: { in: null, out: null },
        opened: "2026-12-01T11:00:00Z",
        closed: "2026-12-01T12:00:00Z",
        base: null,
        ref: null,
        pr: null,
        summary: "Criterion 2 was not met.",
        notes: null,
      },
      {
        id: "T003",
        node: "P9-N001",
        step: "execute",
        status: "closed",
        role: "implementer",
        model: "recorded-model",
        session: null,
        tokens: { in: null, out: null },
        opened: "2026-12-02T09:00:00Z",
        closed: "2026-12-02T10:00:00Z",
        base: null,
        ref: "def5678",
        pr: null,
        summary: "The rework, fixing criterion 2.",
        notes: null,
      },
      {
        id: "T004",
        node: "P9-N002",
        step: "verify",
        status: "closed",
        role: "reviewer",
        model: "recorded-model",
        session: null,
        tokens: { in: null, out: null },
        opened: "2026-12-02T10:00:00Z",
        closed: "2026-12-02T11:00:00Z",
        base: null,
        ref: null,
        pr: null,
        summary: "Every criterion was met.",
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
  close(): Promise<void>;
}
interface Page {
  goto(url: string): Promise<{ status(): number } | null>;
  click(selector: string): Promise<void>;
  content(): Promise<string>;
  isVisible(selector: string): Promise<boolean>;
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
}

/** Ambient, browser-side only: every `page.waitForFunction` callback
 * below runs inside the page over CDP, never in this process, but
 * this file is checked against Node's lib (no DOM), so `document` is
 * declared loosely here rather than adding the DOM lib to the whole
 * project for one script (the same choice `pullRequestCheckStateCheck.ts`
 * makes). */
declare const document: {
  querySelector(selector: string): unknown;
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

    // Selects the node: the panel is fetched in the background and
    // injected beside the tree (appScript.ts), never server-rendered
    // with this page.
    await page.click('[data-select="P9-N001"]');
    await page.waitForFunction(
      () => !!document.querySelector('[data-node-panel-for="P9-N001"]'),
      undefined,
      { timeout: 5000 },
    );

    const html = await page.content();
    check(
      "the latest iteration (the second) is open with its own detail",
      html.includes("data-iteration-latest") &&
        html.includes('data-iteration-number="2"') &&
        html.includes("The rework, fixing criterion 2.") &&
        html.includes('data-iteration-verify="met"'),
    );
    check(
      "the first iteration is folded, named by number and result",
      html.includes("data-iterations-earlier") &&
        html.includes('data-iteration-number="1"') &&
        html.includes("not met"),
    );

    check(
      "the folded iteration is in the page but not visible before it is opened",
      !(await page.isVisible(
        '[data-iterations-earlier] li[data-iteration-number="1"]',
      )),
    );

    // The iterations live inside the Tasks section, itself a `<details>`
    // folded shut by the redesigned panel (P5-N069): opening it first
    // is what makes the nested "Earlier iterations" fold clickable.
    await page.click("[data-panel-tasks] summary");
    await page.click("[data-iterations-earlier] summary");

    check(
      "opening the fold makes the earlier iteration visible",
      await page.isVisible(
        '[data-iterations-earlier] li[data-iteration-number="1"]',
      ),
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
