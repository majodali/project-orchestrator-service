/**
 * A hand-run check that the node page shows who answered and the
 * decision a close under `approvedBy` rested on, as a link, in a span
 * marked `data-approved-by`, and shows no owner's words (node
 * P2-N300, criterion 13) — the same pattern `landingDecisionCheck.ts`
 * uses for its own fields.
 *
 *   npx tsx src/view/preview/approvedByCheck.ts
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

const VIEW_TOKEN = "preview-approved-by-check-token";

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

const CITED_QUESTION = "May the attached assistant close low-risk decisions?";
const CLOSED_QUESTION = "A repeat question the owner already answered?";

function fixtureState(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      {
        id: "P1-N001",
        kind: "work",
        title: "A node with a decision closed under approvedBy",
        outcome: "The node exists and works.",
        stage: "specified",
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
    ],
    tasks: [],
    decisions: [
      {
        id: "D423",
        node: null,
        question: CITED_QUESTION,
        options: [],
        default: "yes, with the stated exclusions",
        chosen: "yes, with the stated exclusions",
        decided: "2026-12-03",
        rationale: null,
        answeredBy: "view",
        ownerWords: null,
        approvedBy: null,
        standing: true,
        source: null,
        replaces: null,
        replacedBy: null,
      },
      {
        id: "D910",
        node: "P1-N001",
        question: CLOSED_QUESTION,
        options: [],
        default: "acknowledge",
        chosen: "acknowledge",
        decided: "2026-12-14",
        rationale: null,
        answeredBy: "session_attached",
        ownerWords: null,
        approvedBy: "D423",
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
  const sha = createHash("sha1").update("approved-by-check").digest("hex");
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
    await page.goto(`${base}/view/majodali/project-orchestrator/node/P1-N001`);
    await page.waitForFunction(
      () => !!document.querySelector('[data-decision="D910"]'),
      undefined,
      { timeout: 5_000 },
    );

    const row = await page.evaluate(() => {
      const el = document.querySelector('[data-decision="D910"]');
      return el ? el.innerHTML : "";
    });
    check(
      "the closed decision's row carries data-approved-by",
      row.includes("data-approved-by"),
    );
    check(
      "the data-approved-by span links to the cited decision, D423",
      /data-approved-by[^>]*>[^<]*<a href="#D423">D423<\/a>/.test(row),
    );
    check(
      "the row still shows who answered",
      /data-answered-by[^>]*>answered by session_attached/.test(row),
    );
    check("the row shows no owner's words", !row.includes("data-owner-words"));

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
