/**
 * A hand-run check of the view at the full width of the window (node
 * P5-N030), against a real browser — the same pattern
 * `dependencyHighlightCheck.ts` uses, and for the same reason: a
 * page's measured width at a real viewport size is not something
 * vitest's fakes render. It serves a small fixture tree over an
 * in-memory repository and, in one browser session, at 1440x900 and
 * 1920x1080:
 *
 *   1. the node page's and the task page's content (`header` and
 *      `main`) spans the window less the 24px margin each side that
 *      `body`'s own padding already states (criterion 1), printing
 *      every measured width. The tree page's own header moved inside
 *      band 1's collapsed provenance control, and its `main` now
 *      manages its own band padding, since node P5-N063 (C1): this
 *      check no longer measures either against the plain page's
 *      margin on that one page; `landingBandOneCheck.ts` is where the
 *      tree page's own width-and-height story is checked now (D451,
 *      RU-014 by analogy);
 *   2. on the tree page, with a node selected so the panel is shown,
 *      the tree and the panel keep their stated 420px/320px minimum
 *      and otherwise divide the window 3:2 (criterion 2), printing
 *      each measured width;
 *   3. the sign-in page keeps its own narrow column at 1440px instead
 *      of growing with the window (criterion 1's exception).
 *
 * Then at a phone's width (360x640, V12):
 *
 *   4. the tree and the panel still stack, one below the other, and
 *      the page does not scroll sideways (criterion 4).
 *
 *   npx tsx src/view/preview/fullWidthCheck.ts
 *
 * Exits non-zero naming the first check that failed; prints every
 * measured width and each check's result otherwise, so a pull request
 * can carry both the before and the after figures (RU-019).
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

const VIEW_TOKEN = "preview-full-width-check-token";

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

/** A root and one selectable child, plus one task on the child so the
 * task page has something to render. */
function fixtureState(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      {
        id: "P1-N001",
        kind: "work",
        title: "Root of the full-width check's fixture",
        outcome: "The fixture exists.",
        stage: "broken-down",
        parent: null,
        repository: null,
        nextStep: "execute",
        after: [],
        hold: null,
        start: "auto",
        docs: { plan: null, spec: null },
        done: null,
        note: null,
      },
      {
        id: "P1-N002",
        kind: "work",
        title: "The node this check selects",
        outcome: "The node exists.",
        stage: "executing",
        parent: "P1-N001",
        repository: null,
        nextStep: "execute",
        after: [],
        hold: null,
        start: "auto",
        docs: { plan: null, spec: null },
        done: null,
        note: null,
      },
    ],
    tasks: [
      {
        id: "T001",
        node: "P1-N002",
        step: "execute",
        status: "open",
        role: "implementer",
        model: "recorded-model",
        session: null,
        tokens: { in: null, out: null },
        opened: "2026-12-01T10:00:00Z",
        closed: null,
        base: null,
        ref: null,
        pr: null,
        summary: null,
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
  /** A real function, run in the page over CDP: a *string* here would
   * be parsed by the page's own `eval`, which the strict CSP this
   * node adds (`script-src 'self'`, no `'unsafe-eval'`) refuses. */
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
 * `dependencyHighlightCheck.ts` makes. */
declare const document: {
  documentElement: { clientWidth: number; scrollWidth: number };
  querySelector(selector: string): {
    getBoundingClientRect(): {
      x: number;
      y: number;
      width: number;
      height: number;
    };
    hasAttribute(name: string): boolean;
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

interface Widths {
  clientWidth: number;
  scrollWidth: number;
  header: number | null;
  main: number | null;
}

function measurePage(page: Page): Promise<Widths> {
  return page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    header:
      document.querySelector("header")?.getBoundingClientRect().width ?? null,
    main: document.querySelector("main")?.getBoundingClientRect().width ?? null,
  })) as Promise<Widths>;
}

const MARGIN_PX = 48; // 24px each side, body's own padding.

async function checkPageSpansWidth(
  page: Page,
  base: string,
  path: string,
  label: string,
): Promise<void> {
  const res = await page.goto(`${base}${path}`);
  check(`${label} loads`, res?.status() === 200, `status=${res?.status()}`);
  const w = await measurePage(page);
  const expected = w.clientWidth - MARGIN_PX;
  check(
    `${label}: header spans the window less the margin`,
    w.header !== null && Math.abs(w.header - expected) <= 2,
    `header=${w.header}, window=${w.clientWidth}, expected≈${expected}`,
  );
  check(
    `${label}: main spans the window less the margin`,
    w.main !== null && Math.abs(w.main - expected) <= 2,
    `main=${w.main}, window=${w.clientWidth}, expected≈${expected}`,
  );
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = "majodali/project-orchestrator";
  delete process.env.MCP_AUTH_TOKEN;

  const repo = new InMemoryRepo();
  const sha = createHash("sha1").update("full-width-check").digest("hex");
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
      { name: "1440x900", width: 1440, height: 900 },
      { name: "1920x1080", width: 1920, height: 1080 },
    ]) {
      console.log(`\n--- ${size.name} ---`);
      const context = await browser.newContext({
        viewport: { width: size.width, height: size.height },
      });
      await context.addCookies([
        { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
      ]);
      const page = await context.newPage();

      // 1. The node and task pages each span the window less the
      // margin (criterion 1). The tree page no longer does, since
      // node P5-N063 (C1): see this file's own header comment.
      await checkPageSpansWidth(
        page,
        base,
        "/view/majodali/project-orchestrator/node/P1-N002",
        `${size.name} node page`,
      );
      await checkPageSpansWidth(
        page,
        base,
        "/view/majodali/project-orchestrator/task/T001",
        `${size.name} task page`,
      );

      // 2. The tree and the panel: back on the tree page, select the
      // node so the panel is shown, then measure both (criterion 2).
      await page.goto(`${base}/view/majodali/project-orchestrator?open=all`);
      await page.click('a[data-select="P1-N002"]');
      await page.waitForFunction(
        () =>
          !document
            .querySelector("aside[data-node-panel]")
            ?.hasAttribute("hidden"),
        undefined,
        { timeout: 5_000 },
      );
      const split = await page.evaluate(() => {
        const section = document.querySelector(".split>section");
        const aside = document.querySelector("aside[data-node-panel]");
        return {
          section: section?.getBoundingClientRect() ?? null,
          aside: aside?.getBoundingClientRect() ?? null,
        };
      });
      check(
        `${size.name}: the tree keeps its stated 420px minimum`,
        split.section !== null && split.section.width >= 418,
        `tree=${split.section?.width}`,
      );
      check(
        `${size.name}: the panel keeps its stated 320px minimum`,
        split.aside !== null && split.aside.width >= 318,
        `panel=${split.aside?.width}`,
      );
      check(
        `${size.name}: the tree is wider than the panel (3:2 of the extra space)`,
        split.section !== null &&
          split.aside !== null &&
          split.section.width > split.aside.width,
        `tree=${split.section?.width}, panel=${split.aside?.width}`,
      );
      console.log(
        `  tree width=${split.section?.width}, panel width=${split.aside?.width}`,
      );

      // 3. The sign-in page keeps its own narrow column.
      await context.addCookies([
        { name: VIEW_COOKIE_NAME, value: "", url: base },
      ]);
      const signInPage = await context.newPage();
      const signInRes = await signInPage.goto(`${base}/view/sign-in`);
      check(
        `${size.name}: sign-in page loads`,
        signInRes?.status() === 200,
        `status=${signInRes?.status()}`,
      );
      const signInMain = await signInPage.evaluate(
        () =>
          document.querySelector("main")?.getBoundingClientRect().width ?? null,
      );
      check(
        `${size.name}: sign-in page stays narrow`,
        signInMain !== null && signInMain < 600,
        `main=${signInMain}`,
      );

      await context.close();
    }

    // 4. A phone's width (360x640, V12): the split still stacks and
    // the page does not scroll sideways (criterion 4).
    {
      console.log(`\n--- 360x640 (phone) ---`);
      const context = await browser.newContext({
        viewport: { width: 360, height: 640 },
      });
      await context.addCookies([
        { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
      ]);
      const page = await context.newPage();
      await page.goto(`${base}/view/majodali/project-orchestrator?open=all`);
      await page.click('a[data-select="P1-N002"]');
      await page.waitForFunction(
        () =>
          !document
            .querySelector("aside[data-node-panel]")
            ?.hasAttribute("hidden"),
        undefined,
        { timeout: 5_000 },
      );
      const phone = await page.evaluate(() => ({
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        section:
          document.querySelector(".split>section")?.getBoundingClientRect() ??
          null,
        aside:
          document
            .querySelector("aside[data-node-panel]")
            ?.getBoundingClientRect() ?? null,
      }));
      check(
        "phone width: the page does not scroll sideways",
        phone.scrollWidth <= phone.clientWidth,
        `scrollWidth=${phone.scrollWidth}, clientWidth=${phone.clientWidth}`,
      );
      check(
        "phone width: the tree and the panel stack, one below the other",
        phone.section !== null &&
          phone.aside !== null &&
          phone.aside.y >= phone.section.y + phone.section.height - 2,
        `tree bottom=${phone.section ? phone.section.y + phone.section.height : null}, panel top=${phone.aside?.y}`,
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
