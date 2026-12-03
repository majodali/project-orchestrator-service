/**
 * A hand-run check of the landing page's height (node P5-N063, C1,
 * "The page that fits one screen", criteria 1 to 3) — the same
 * pattern `fullWidthCheck.ts` uses, and for the same reason: a page's
 * measured height at a real viewport size is not something vitest's
 * fakes render. It serves a fixture tree over an in-memory repository
 * — one root, held so it needs the owner and opens by default, with
 * 50 plain leaf children — and checks, in one browser session:
 *
 *   1. at 1600 × 1000 the landing page does not scroll:
 *      `document.documentElement.scrollHeight` equals
 *      `window.innerHeight` (criterion 1);
 *   2. at 1600 × 1000, with the default fold, at least 32 node rows
 *      are fully inside the first screen (criterion 2);
 *   3. at 1280 × 800 the page does not scroll and at least 24 node
 *      rows are fully inside the first screen (criterion 3).
 *
 *   npx tsx src/view/preview/landingHeightCheck.ts
 *
 * Exits non-zero naming the first check that failed; prints every
 * measured figure and each check's result otherwise, so a pull
 * request can carry both the before and the after numbers (RU-019:
 * the present view measured 22 of 217 rows at 1600 × 1000, 9.77
 * screens tall, and 15 of 217, 14.08 screens, at 1280 × 800).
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

const VIEW_TOKEN = "preview-landing-height-check-token";
const CHILD_COUNT = 50;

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

/** One held root (needs the owner, so it opens by default) with
 * `CHILD_COUNT` plain leaf children: every child's row renders once
 * the root is open, with no further fold of its own to worry about. */
function fixtureState(): State {
  const children: State["nodes"] = [];
  for (let i = 1; i <= CHILD_COUNT; i++) {
    const id = `P1-N${String(i).padStart(3, "0")}`;
    children.push({
      id,
      kind: "work",
      title: `Child ${i} of the height fixture`,
      outcome: `${id} exists and works.`,
      stage: "specified",
      parent: "P1-N000",
      repository: null,
      nextStep: "execute",
      after: [],
      hold: null,
      start: "auto",
      docs: { plan: null, spec: null },
      done: null,
      note: null,
    });
  }
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      {
        id: "P1-N000",
        kind: "work",
        title: "The held root of the height fixture",
        outcome: "The root exists and works.",
        stage: "broken-down",
        parent: null,
        repository: null,
        nextStep: "execute",
        after: [],
        hold: { kind: "gated", reason: "owner review" },
        start: "auto",
        docs: { plan: null, spec: null },
        done: null,
        note: null,
      },
      ...children,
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
  evaluate<T>(fn: (arg: never) => T): Promise<T>;
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
}

/** Ambient, browser-side only: every `page.evaluate` callback below
 * runs inside the page over CDP, never in this process, but this file
 * is checked against Node's lib (no DOM) — the same choice
 * `fullWidthCheck.ts` makes. */
declare const document: {
  documentElement: { scrollHeight: number; clientHeight: number };
  querySelectorAll(selector: string): ArrayLike<{
    getBoundingClientRect(): { top: number; bottom: number; height: number };
  }>;
};
declare const window: { innerHeight: number };

let failed = false;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) {
    console.log(`PASS — ${name}${detail ? `: ${detail}` : ""}`);
  } else {
    failed = true;
    console.error(`FAIL — ${name}${detail ? `: ${detail}` : ""}`);
  }
}

interface Measurement {
  scrollHeight: number;
  innerHeight: number;
  rowsFullyVisible: number;
  totalRows: number;
}

function measure(page: Page): Promise<Measurement> {
  return page.evaluate(() => {
    const rows = document.querySelectorAll("li[data-node]");
    let fullyVisible = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]!.getBoundingClientRect();
      if (r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight) {
        fullyVisible++;
      }
    }
    return {
      scrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
      rowsFullyVisible: fullyVisible,
      totalRows: rows.length,
    };
  }) as Promise<Measurement>;
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = "majodali/project-orchestrator";
  delete process.env.MCP_AUTH_TOKEN;

  const repo = new InMemoryRepo();
  const sha = createHash("sha1").update("landing-height-check").digest("hex");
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

    for (const size of [
      { name: "1600x1000", width: 1600, height: 1000, minRows: 32 },
      { name: "1280x800", width: 1280, height: 800, minRows: 24 },
    ]) {
      console.log(`\n--- ${size.name} ---`);
      const context = await browser.newContext({
        viewport: { width: size.width, height: size.height },
      });
      await context.addCookies([
        { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
      ]);
      const page = await context.newPage();
      const res = await page.goto(`${base}/view/majodali/project-orchestrator`);
      check(
        `${size.name}: loads`,
        res?.status() === 200,
        `status=${res?.status()}`,
      );
      await page.waitForFunction(
        () => document.querySelectorAll("li[data-node]").length > 0,
        undefined,
        { timeout: 5_000 },
      );

      const m = await measure(page);
      console.log(
        `  scrollHeight=${m.scrollHeight}, innerHeight=${m.innerHeight}, ` +
          `rows fully visible=${m.rowsFullyVisible} of ${m.totalRows}`,
      );
      check(
        `${size.name}: the landing page does not scroll (criterion ${size.width === 1600 ? 1 : 3})`,
        m.scrollHeight === m.innerHeight,
        `scrollHeight=${m.scrollHeight}, innerHeight=${m.innerHeight}`,
      );
      check(
        `${size.name}: at least ${size.minRows} node rows are fully inside the first screen (criterion ${size.width === 1600 ? 2 : 3})`,
        m.rowsFullyVisible >= size.minRows,
        `rows fully visible=${m.rowsFullyVisible}`,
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
