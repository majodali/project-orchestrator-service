/**
 * A hand-run check of the tree's dependency highlighting (node
 * P5-N023; the specification of P5-N003, "The path", X6), against a
 * real browser. `test/viewDependencyHighlight.test.ts` covers the one
 * part vitest's fakes can render: each row's server-rendered
 * `data-after`. The highlighting itself — `appScript.ts`'s
 * `highlightDependencies` and `clearDependencyHighlight` reading that
 * data on selection — runs only in a DOM, which vitest's fakes never
 * execute; this script is that test. Playwright is not a dependency
 * of this repository (as `view:shots` already notes): this script
 * `require`s the copy pre-installed in Claude Code sessions, the same
 * way `selfUpdateCheck.ts` and `ownerActionsCheck.ts` do.
 *
 *   npx tsx src/view/preview/dependencyHighlightCheck.ts
 *
 * It serves the same named subtree as the vitest test over an
 * in-memory repository (A: nothing waits on; B waits on A; C waits on
 * B, so transitively on A; D also waits on A directly; E waits on a
 * hidden check node, so it carries no edge at all), then in one
 * browser session:
 *
 *   1. selects C and checks that B is marked `dep-requires` (direct)
 *      and A is marked `dep-requires-indirect` (transitive), with no
 *      mark on C, D or E, and nothing marked `dep-required-by*`;
 *   2. selects A instead, without closing the panel first, and checks
 *      the marks from C's selection are gone and in their place B and
 *      D are marked `dep-required-by` (direct) and C is marked
 *      `dep-required-by-indirect` (transitive, through B);
 *   3. closes the panel and checks every mark is cleared.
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

const VIEW_TOKEN = "preview-dependency-highlight-check-token";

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

/** A: nothing waits on; B waits on A; C waits on B (so transitively on
 * A); D also waits on A directly; E waits on a hidden check node —
 * the same subtree `test/viewDependencyHighlight.test.ts` names. */
function subtreeState(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      {
        id: "P9-N001",
        kind: "work",
        title: "Root of the dependency subtree",
        outcome: "The subtree exists.",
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
        id: "P9-N002",
        kind: "work",
        title: "A, which nothing waits on",
        outcome: "A exists.",
        stage: "specified",
        parent: "P9-N001",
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
        id: "P9-N003",
        kind: "work",
        title: "B, which waits on A",
        outcome: "B exists.",
        stage: "identified",
        parent: "P9-N001",
        repository: null,
        nextStep: "execute",
        after: ["P9-N002"],
        hold: null,
        start: "auto",
        docs: { plan: null, spec: null },
        done: null,
        note: null,
      },
      {
        id: "P9-N004",
        kind: "work",
        title: "C, which waits on B",
        outcome: "C exists.",
        stage: "identified",
        parent: "P9-N001",
        repository: null,
        nextStep: "execute",
        after: ["P9-N003"],
        hold: null,
        start: "auto",
        docs: { plan: null, spec: null },
        done: null,
        note: null,
      },
      {
        id: "P9-N005",
        kind: "work",
        title: "D, which also waits on A directly",
        outcome: "D exists.",
        stage: "identified",
        parent: "P9-N001",
        repository: null,
        nextStep: "execute",
        after: ["P9-N002"],
        hold: null,
        start: "auto",
        docs: { plan: null, spec: null },
        done: null,
        note: null,
      },
      {
        id: "P9-N006",
        kind: "check",
        title: "A hidden check node",
        outcome: null,
        stage: "identified",
        parent: "P9-N001",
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
        id: "P9-N007",
        kind: "work",
        title: "E, which waits on the hidden check",
        outcome: "E exists.",
        stage: "identified",
        parent: "P9-N001",
        repository: null,
        nextStep: "execute",
        after: ["P9-N006"],
        hold: null,
        start: "auto",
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
  evaluate<T, A>(fn: (arg: A) => T, arg: A): Promise<T>;
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
}

/** Ambient, browser-side only: every `page.evaluate` callback below
 * runs inside the page over CDP, never in this process, but this file
 * is checked against Node's lib (no DOM), so `document` is declared
 * loosely here rather than adding the DOM lib to the whole project
 * for one script (the same choice `selfUpdateCheck.ts` makes). */
declare const document: {
  querySelectorAll(selector: string): Array<{
    getAttribute(name: string): string | null;
    classList: { contains(name: string): boolean };
  }>;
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

const DEP_CLASSES = [
  "dep-requires",
  "dep-requires-indirect",
  "dep-required-by",
  "dep-required-by-indirect",
] as const;
type DepClass = (typeof DEP_CLASSES)[number];

/** Every shown row's id mapped to the one `DEP_CLASSES` member it
 * carries, or null when it carries none. Throws if a row carries more
 * than one, which would itself be a bug worth failing loudly on. */
function markedClasses(): Promise<Record<string, DepClass | null>> {
  return page.evaluate((classes: readonly string[]) => {
    const out: Record<string, string | null> = {};
    document.querySelectorAll("li[data-node]").forEach((li) => {
      const id = li.getAttribute("data-node");
      if (!id) return;
      const found = classes.filter((c) => li.classList.contains(c));
      if (found.length > 1) {
        throw new Error(
          `${id} carries more than one dep-* class: ${found.join(", ")}`,
        );
      }
      out[id] = found[0] ?? null;
    });
    return out;
  }, DEP_CLASSES) as Promise<Record<string, DepClass | null>>;
}

let page: Page;

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = "majodali/project-orchestrator";
  delete process.env.MCP_AUTH_TOKEN;

  const repo = new InMemoryRepo();
  const sha = createHash("sha1")
    .update("dependency-highlight-check")
    .digest("hex");
  repo.setFile(sha, "orchestration/state.json", stateJson(subtreeState()));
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
    page = await context.newPage();
    // `?open=all`: the subtree's rows are otherwise folded shut under
    // the default "owner" mode, since nothing in it needs the owner.
    await page.goto(`${base}/view/majodali/project-orchestrator?open=all`);

    // The hidden check node carries no row to select or mark.
    const noCheckRow = await page.evaluate(
      () => document.querySelectorAll('li[data-node="P9-N006"]').length,
    );
    check("the hidden check node carries no row", noCheckRow === 0);

    // 1. Select C: B direct, A indirect; nothing else, either direction.
    await page.click('a[data-select="P9-N004"]');
    await page.waitForFunction(
      () =>
        document
          .querySelectorAll('li[data-node="P9-N003"]')[0]
          ?.classList.contains("dep-requires") ?? false,
      undefined,
      { timeout: 5_000 },
    );
    const afterC = await markedClasses();
    check(
      "selecting C marks B dep-requires (direct)",
      afterC["P9-N003"] === "dep-requires",
      String(afterC["P9-N003"]),
    );
    check(
      "selecting C marks A dep-requires-indirect (transitive, through B)",
      afterC["P9-N002"] === "dep-requires-indirect",
      String(afterC["P9-N002"]),
    );
    check(
      "selecting C marks nothing on C, D or E",
      afterC["P9-N004"] === null &&
        afterC["P9-N005"] === null &&
        afterC["P9-N007"] === null,
      JSON.stringify([afterC["P9-N004"], afterC["P9-N005"], afterC["P9-N007"]]),
    );

    // 2. Select A, without closing the panel: C's marks clear, and B
    // and D (direct) plus C (indirect, through B) mark the other way.
    await page.click('a[data-select="P9-N002"]');
    await page.waitForFunction(
      () =>
        document
          .querySelectorAll('li[data-node="P9-N003"]')[0]
          ?.classList.contains("dep-required-by") ?? false,
      undefined,
      { timeout: 5_000 },
    );
    const afterA = await markedClasses();
    check(
      "selecting A clears C's earlier marks",
      afterA["P9-N003"] !== "dep-requires" &&
        afterA["P9-N002"] !== "dep-requires-indirect",
    );
    check(
      "selecting A marks B dep-required-by (direct)",
      afterA["P9-N003"] === "dep-required-by",
      String(afterA["P9-N003"]),
    );
    check(
      "selecting A marks D dep-required-by (direct)",
      afterA["P9-N005"] === "dep-required-by",
      String(afterA["P9-N005"]),
    );
    check(
      "selecting A marks C dep-required-by-indirect (transitive, through B)",
      afterA["P9-N004"] === "dep-required-by-indirect",
      String(afterA["P9-N004"]),
    );
    check("selecting A marks nothing on E", afterA["P9-N007"] === null);

    // 3. Close the panel: every mark clears.
    await page.click("[data-panel-close]");
    await page.waitForFunction(
      () =>
        document.querySelectorAll(
          "li.dep-requires, li.dep-requires-indirect, li.dep-required-by, li.dep-required-by-indirect",
        ).length === 0,
      undefined,
      { timeout: 5_000 },
    );
    const afterClose = await markedClasses();
    check(
      "closing the panel clears every mark",
      Object.values(afterClose).every((c) => c === null),
      JSON.stringify(afterClose),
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
