/**
 * A hand-run check of the highlights panel (node P5-N052), against a
 * real browser — the same pattern `nextAttentionCheck.ts` uses, and
 * for the same reason: criterion 5 ("the text is shown as text: no
 * markup in it is rendered") is only truly settled by what a real DOM
 * parses the markup-shaped text into, which vitest's string assertions
 * cannot see.
 *
 *   npx tsx src/view/preview/highlightsPanelCheck.ts
 *
 * It starts `createApp()` on a free port over an in-memory repository
 * and checks, in one browser session:
 *
 *   1. the panel sits in band 2, above band 3's tree (node P5-N063,
 *      C1, moved it there; the specification's "Right: the
 *      highlights panel");
 *   2. its text renders literally — a `<b>`/backtick-laced string
 *      creates no `<b>` or `<code>` element, and the DOM's own text
 *      content is exactly what was stored;
 *   3. a highlights record under 24 hours old carries no stale mark;
 *   4. one over 24 hours old is marked stale.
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

const VIEW_TOKEN = "preview-highlights-panel-check-token";
const NOW = new Date("2026-12-03T12:00:00Z");

/** The same shape as `test/support/view.ts`'s `FakeRepository`, kept
 * apart from `test/` for the same reason the other preview checks do. */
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

const MARKUP_TEXT =
  "Shipped the <b>release</b>, next up `the migration` & more.";

function fixtureState(at: string): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      {
        id: "P1-N001",
        kind: "work",
        title: "The root of the fixture",
        outcome: "It exists.",
        stage: "done",
        parent: null,
        repository: null,
        nextStep: "execute",
        after: [],
        hold: null,
        start: "auto",
        docs: { plan: null, spec: null },
        done: "2026-12-03",
        note: null,
      },
    ],
    tasks: [],
    decisions: [],
    highlights: {
      text: MARKUP_TEXT,
      at,
      session: "session_fixturesessionid",
      sha: "a".repeat(40),
    },
  };
}

function stateJson(state: State): string {
  return JSON.stringify(state, null, 2) + "\n";
}

/** The schema's timestamp carries no milliseconds. */
function isoNoMillis(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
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
  evaluate<T, A = undefined>(fn: (arg: A) => T, arg?: A): Promise<T>;
}

/** Ambient, browser-side only, as the other preview scripts declare
 * their own for the same reason: every `evaluate` callback below runs
 * inside the page over CDP, never in this process. */
declare const document: {
  querySelector(selector: string): {
    textContent: string | null;
    hasAttribute(name: string): boolean;
    querySelector(selector: string): unknown;
    compareDocumentPosition(other: unknown): number;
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

async function serveState(state: State): Promise<{
  base: string;
  close: () => void;
}> {
  const repo = new InMemoryRepo();
  const sha = createHash("sha1")
    .update(`highlights-check-${Math.random()}`)
    .digest("hex");
  repo.setFile(sha, "orchestration/state.json", stateJson(state));
  repo.heads.set("main", sha);
  const app = createApp({ view: { reader: repo, now: () => NOW } });
  const port = await freePort();
  const server = serve({ fetch: app.fetch, port });
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => server.close(),
  };
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = "majodali/project-orchestrator";
  delete process.env.MCP_AUTH_TOKEN;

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

    // 1 and 2: fresh highlights, 2 hours old — no stale mark, text
    // rendered literally.
    {
      const freshAt = isoNoMillis(new Date(NOW.getTime() - 2 * 3600_000));
      const { base, close } = await serveState(fixtureState(freshAt));
      await context.addCookies([
        { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
      ]);
      const page = await context.newPage();
      const res = await page.goto(`${base}/view/majodali/project-orchestrator`);
      check("the tree page loads", res?.status() === 200);

      const order = await page.evaluate(() => {
        const highlights = document.querySelector("[data-highlights]");
        // Node P5-N063 (C1) moved the highlights panel into band 2,
        // ahead of the tree (band 3, `data-band="work"`); the old
        // counts summary (`[data-summary]`) is conditional now (only
        // project decisions), absent on this fixture.
        const work = document.querySelector('[data-band="work"]');
        if (!highlights || !work) return null;
        // Node.DOCUMENT_POSITION_FOLLOWING = 4: work comes after.
        return Boolean(highlights.compareDocumentPosition(work) & 4);
      });
      check(
        "the panel sits above band 3, the tree",
        order === true,
        `order=${order}`,
      );

      const textContent = await page.evaluate(
        () =>
          document.querySelector("[data-highlights-text]")?.textContent ?? null,
      );
      check(
        "the stored text renders literally, verbatim",
        textContent === MARKUP_TEXT,
        `got=${JSON.stringify(textContent)}`,
      );
      const hasBold = await page.evaluate(
        () => document.querySelector("[data-highlights-text] b") !== null,
      );
      check("no <b> element was created from the text", !hasBold);
      const hasCode = await page.evaluate(
        () => document.querySelector("[data-highlights-text] code") !== null,
      );
      check("no <code> element was created from the backticks", !hasCode);

      const stale = await page.evaluate(() =>
        document.querySelector("[data-highlights]")?.hasAttribute("data-stale"),
      );
      check("2 hours old carries no stale mark", stale === false);

      const meta = await page.evaluate(
        () =>
          document.querySelector("[data-highlights-meta]")?.textContent ?? "",
      );
      check(
        "the meta line names how long ago it was written",
        meta.includes("2 hours ago"),
        `meta=${JSON.stringify(meta)}`,
      );

      const figuresText = await page.evaluate(
        () =>
          document.querySelector("[data-highlights-figures]")?.textContent ??
          "",
      );
      check(
        "the figures line shows the done-against-total count",
        figuresText.includes("1 of 1 work node done"),
        `figures=${JSON.stringify(figuresText)}`,
      );
      check(
        "the figures line shows a node finished in the last 24 hours",
        figuresText.includes("1 finished in the last 24 hours"),
        `figures=${JSON.stringify(figuresText)}`,
      );

      close();
    }

    // 3 and 4: 30 hours old — stale.
    {
      const staleAt = isoNoMillis(new Date(NOW.getTime() - 30 * 3600_000));
      const { base, close } = await serveState(fixtureState(staleAt));
      await context.addCookies([
        { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
      ]);
      const page = await context.newPage();
      await page.goto(`${base}/view/majodali/project-orchestrator`);
      const stale = await page.evaluate(() =>
        document.querySelector("[data-highlights]")?.hasAttribute("data-stale"),
      );
      check("30 hours old is marked stale", stale === true);
      close();
    }

    await context.close();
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
