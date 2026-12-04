/**
 * A hand-run check of the tree row's shape (node P5-N063, C1, "The
 * page that fits one screen", criterion 4) — the same pattern
 * `fullWidthCheck.ts` uses. A row holds, besides its title, at most
 * two text elements: its identifier, and, where the node has open
 * decisions, their count. No stage word, no outcome sentence, no
 * "N … below" flag, no hold reason, no "paused by" note and no D222
 * quasi text (now a visual edge, `data-quasi`, asserted elsewhere —
 * `attentionPatchCheck.ts`).
 *
 *   npx tsx src/view/preview/landingRowCheck.ts
 *
 * It serves a fixture with: a plain node with no open decision; a
 * gated node with two open decisions; a node paused by a held
 * ancestor; and a node that finished inside D222's quasi window. Over
 * one browser session it checks, for each watched row:
 *
 *   1. its only text besides the title is the identifier (`.id`), or
 *      the identifier plus the decision count (`.dcount`) where it
 *      has open decisions — nothing more;
 *   2. the tree carries no `.stage`, `.row-outcome` or `.flag`
 *      element anywhere (the specification's "What is removed from
 *      the page").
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

const VIEW_TOKEN = "preview-landing-row-check-token";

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

const NOW_MS = Date.parse("2026-12-03T12:00:00Z");

function fixtureState(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      {
        id: "P1-N001",
        kind: "work",
        title: "A root with nothing open",
        outcome: "The root exists and works.",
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
        title: "A plain node with no open decision",
        outcome: "This has an outcome sentence that must not show on the row.",
        stage: "specified",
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
      {
        id: "P1-N003",
        kind: "work",
        title: "A gated node with two open decisions",
        outcome: "An outcome that must not show on the row either.",
        stage: "planned",
        parent: "P1-N001",
        repository: null,
        nextStep: "execute",
        after: [],
        hold: { kind: "gated", reason: "Why this needs the owner, at length." },
        start: "auto",
        docs: { plan: null, spec: null },
        done: null,
        note: null,
      },
      {
        id: "P1-N004",
        kind: "work",
        title: "A node paused by a held ancestor",
        outcome: "This node exists and works.",
        stage: "specified",
        parent: "P1-N005",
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
        id: "P1-N005",
        kind: "work",
        title: "A held node, pausing what is below it",
        outcome: "This node exists and works.",
        stage: "broken-down",
        parent: "P1-N001",
        repository: null,
        nextStep: "execute",
        after: [],
        hold: { kind: "gated", reason: "paused above" },
        start: "auto",
        docs: { plan: null, spec: null },
        done: null,
        note: null,
      },
      {
        id: "P1-N006",
        kind: "work",
        title: "A node that finished inside the quasi window",
        outcome: "This node exists and works.",
        stage: "done",
        parent: "P1-N001",
        repository: null,
        nextStep: "execute",
        after: [],
        hold: null,
        start: "auto",
        docs: { plan: null, spec: null },
        done: new Date(NOW_MS).toISOString().slice(0, 10),
        note: null,
      },
    ],
    tasks: [],
    decisions: [
      {
        id: "D900",
        node: "P1-N003",
        question: "First open decision on the gated node.",
        options: [],
        default: "yes",
        chosen: null,
        decided: null,
        rationale: null,
        answeredBy: null,
        ownerWords: null,
        standing: false,
        source: null,
        replaces: null,
        replacedBy: null,
      },
      {
        id: "D901",
        node: "P1-N003",
        question: "Second open decision on the gated node.",
        options: [],
        default: "no",
        chosen: null,
        decided: null,
        rationale: null,
        answeredBy: null,
        ownerWords: null,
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
  evaluate<T, A = undefined>(fn: (arg: A) => T, arg?: A): Promise<T>;
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
}

declare const document: {
  querySelector(selector: string): {
    textContent: string | null;
    querySelectorAll(selector: string): ArrayLike<{ className: string }>;
  } | null;
  querySelectorAll(selector: string): ArrayLike<unknown>;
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

/** The row's own extra text elements (besides the title): a count of
 * what matches `.id` or `.dcount` directly inside the row, in document
 * order of class names, for one node id. */
async function extraElements(page: Page, nodeId: string): Promise<string[]> {
  return page.evaluate((id: string) => {
    const li = document.querySelector('li[data-node="' + id + '"]');
    if (!li) return [];
    const first = (
      li as unknown as {
        firstElementChild: {
          tagName: string;
          firstElementChild: {
            querySelectorAll(s: string): ArrayLike<{ className: string }>;
          } | null;
        } | null;
      }
    ).firstElementChild;
    const body = first
      ? first.tagName === "DETAILS"
        ? first.firstElementChild
        : (first as unknown as {
            querySelectorAll(s: string): ArrayLike<{ className: string }>;
          })
      : null;
    if (!body) return [];
    const out: string[] = [];
    const all = body.querySelectorAll(
      ".id, .dcount, .stage, .row-outcome, .flag",
    );
    for (let i = 0; i < all.length; i++) out.push(all[i]!.className);
    return out;
  }, nodeId);
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = "majodali/project-orchestrator";
  delete process.env.MCP_AUTH_TOKEN;

  const repo = new InMemoryRepo();
  const sha = createHash("sha1").update("landing-row-check").digest("hex");
  repo.setFile(sha, "orchestration/state.json", stateJson(fixtureState()));
  repo.heads.set("main", sha);

  const app = createApp({
    view: { reader: repo, now: () => new Date(NOW_MS) },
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
      Math.floor(NOW_MS / 1000) + 3600,
    );
    const context = await browser.newContext({
      viewport: { width: 1200, height: 800 },
    });
    await context.addCookies([
      { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
    ]);
    const page = await context.newPage();
    await page.goto(`${base}/view/majodali/project-orchestrator?open=all`);
    await page.waitForFunction(
      () => !!document.querySelector('li[data-node="P1-N006"]'),
      undefined,
      { timeout: 5_000 },
    );

    const plain = await extraElements(page, "P1-N002");
    check(
      "a plain node's row carries only its identifier besides the title",
      plain.length === 1 && plain[0] === "id",
      JSON.stringify(plain),
    );

    const gated = await extraElements(page, "P1-N003");
    check(
      "a gated node with two open decisions carries its identifier and a decision count of 2, nothing else",
      gated.length === 2 && gated[0] === "id" && gated[1] === "dcount",
      JSON.stringify(gated),
    );
    const dcountText = await page.evaluate((id: string) => {
      const li = document.querySelector('li[data-node="' + id + '"]');
      const el = li
        ? (
            li as unknown as {
              querySelector(s: string): { textContent: string | null } | null;
            }
          ).querySelector("[data-decisions-of]")
        : null;
      return el ? (el.textContent ?? "").trim() : null;
    }, "P1-N003");
    check(
      "the decision count reads 2, never the questions themselves",
      dcountText === "2",
      `dcountText=${JSON.stringify(dcountText)}`,
    );

    const paused = await extraElements(page, "P1-N004");
    check(
      "a node paused by a held ancestor carries only its identifier: no 'paused by' note",
      paused.length === 1 && paused[0] === "id",
      JSON.stringify(paused),
    );
    const pausedByAttr = await page.evaluate(() => {
      const li = document.querySelector(
        'li[data-node="P1-N004"]',
      ) as unknown as {
        getAttribute(name: string): string | null;
      } | null;
      return li ? li.getAttribute("data-paused-by") : null;
    });
    check(
      "which ancestor pauses it is kept as an attribute, not shown as text",
      pausedByAttr === "P1-N005",
      `data-paused-by=${JSON.stringify(pausedByAttr)}`,
    );

    const quasiRow = await extraElements(page, "P1-N006");
    check(
      "a node inside D222's quasi window carries only its identifier: no quasi text flag",
      quasiRow.length === 1 && quasiRow[0] === "id",
      JSON.stringify(quasiRow),
    );
    const quasiAttr = await page.evaluate(
      () =>
        !!document
          .querySelector('li[data-node="P1-N006"]')
          ?.querySelectorAll("[data-quasi]").length,
    );
    // The quasi edge is on the `<li>` itself, not a descendant: a
    // separate, direct check of that attribute (D438's "Nine classes
    // six marks").
    const quasiOnLi = await page.evaluate(() => {
      const li = document.querySelector(
        'li[data-node="P1-N006"]',
      ) as unknown as {
        hasAttribute(name: string): boolean;
      } | null;
      return !!li && li.hasAttribute("data-quasi");
    });
    check(
      "the quasi edge sits on the <li> itself, carrying no text",
      quasiOnLi,
      `quasiAttr(descendant)=${quasiAttr}`,
    );

    const treeHasRemoved = await page.evaluate(() => {
      const tree = document.querySelector("[data-tree]");
      if (!tree) return true;
      return (
        (
          tree as unknown as { querySelectorAll(s: string): ArrayLike<unknown> }
        ).querySelectorAll(".stage, .row-outcome, .flag").length > 0
      );
    });
    check(
      "the tree carries no .stage, .row-outcome or .flag element anywhere",
      treeHasRemoved === false,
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
