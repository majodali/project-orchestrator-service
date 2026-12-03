/**
 * A hand-run check that no decision's question, default or answer
 * form appears inside the tree (node P5-N063, C1, "The page that fits
 * one screen", criterion 6) — the same pattern `fullWidthCheck.ts`
 * uses. It serves a fixture with one open decision on a node, and a
 * second, project-level decision (on no node), then checks, in one
 * browser session:
 *
 *   1. `[data-tree]` carries neither decision's question text nor its
 *      default, and no `form.decide` (the answer form) anywhere
 *      inside it (criterion 6);
 *   2. the node's own decision still carries a count on its row
 *      (`[data-decisions-of]`, criterion 4's own replacement), and the
 *      project decision — which names no node a row could carry it
 *      under — still shows its question and its form outside the
 *      tree, in the one place left for it (the specification's "The
 *      contract in the page" names no other place for a project
 *      decision yet).
 *
 *   npx tsx src/view/preview/landingDecisionCheck.ts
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

const VIEW_TOKEN = "preview-landing-decision-check-token";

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

const NODE_QUESTION = "Does the row's decision count stay off the tree?";
const PROJECT_QUESTION = "Does a project decision still show outside the tree?";

function fixtureState(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      {
        id: "P1-N001",
        kind: "work",
        title: "A gated node with one open decision",
        outcome: "The node exists and works.",
        stage: "planned",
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
    ],
    tasks: [],
    decisions: [
      {
        id: "D900",
        node: "P1-N001",
        question: NODE_QUESTION,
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
        node: null,
        question: PROJECT_QUESTION,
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
  content(): Promise<string>;
  evaluate<T>(fn: (arg: never) => T): Promise<T>;
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
}

declare const document: {
  querySelector(selector: string): {
    innerHTML: string;
    textContent: string | null;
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
  const sha = createHash("sha1").update("landing-decision-check").digest("hex");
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
    const context = await browser.newContext({
      viewport: { width: 1200, height: 800 },
    });
    await context.addCookies([
      { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
    ]);
    const page = await context.newPage();
    await page.goto(`${base}/view/majodali/project-orchestrator?open=all`);
    await page.waitForFunction(
      () => !!document.querySelector('li[data-node="P1-N001"]'),
      undefined,
      { timeout: 5_000 },
    );

    const treeHtml = await page.evaluate(() => {
      const el = document.querySelector("[data-tree]");
      return el ? el.innerHTML : "";
    });
    check(
      "the tree carries neither decision's question text",
      !treeHtml.includes(NODE_QUESTION) && !treeHtml.includes(PROJECT_QUESTION),
    );
    check(
      "the tree carries no decision's default text",
      !/Default:/.test(treeHtml),
    );
    check(
      "the tree carries no answer form (form.decide)",
      !/<form[^>]*class="decide"/.test(treeHtml),
    );
    check(
      "the tree carries no [data-open-decision] (the full question block this child retired)",
      !treeHtml.includes("data-open-decision"),
    );

    const rowDecisionCount = await page.evaluate(() => {
      const li = document.querySelector('li[data-node="P1-N001"]');
      const el = li
        ? (
            li as unknown as {
              querySelector(s: string): { textContent: string | null } | null;
            }
          ).querySelector("[data-decisions-of]")
        : null;
      return el ? (el.textContent ?? "").trim() : null;
    });
    check(
      "the node's row still carries the decision count (criterion 4's replacement)",
      rowDecisionCount === "1",
      `rowDecisionCount=${JSON.stringify(rowDecisionCount)}`,
    );

    const html = await page.content();
    check(
      "the project decision (on no node) still shows its question and form outside the tree",
      html.includes(PROJECT_QUESTION) && /<form[^>]*class="decide"/.test(html),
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
