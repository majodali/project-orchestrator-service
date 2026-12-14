/**
 * A hand-run check of the criteria table's test result (node P5-N128,
 * docs/specs/p5-n128-test-result-on-a-criterion.md, criteria 9 and
 * 10): the panel is fetched in the background and injected beside the
 * tree (`appScript.ts`), which vitest's fakes never run, the same
 * reason `criterionStatusCheck.ts` and the other panel checks under
 * this directory are hand-run scripts too.
 *
 *   npx tsx src/view/preview/criterionTestResultCheck.ts
 *
 * Serves one node with twenty criteria, each naming a test and
 * carrying a 560-character text, a verdict and a result, among them
 * one row with a result beside its verdict, one with a verdict only,
 * and one with neither. Checks the header, each row's own attribute
 * and shown text, and that the panel reads at a phone's width (360x640)
 * with no horizontal scrolling of the page (criterion 10).
 *
 * Exits non-zero naming the first check that failed; prints each
 * check's result otherwise.
 */

import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { createServer } from "node:net";

import { serve } from "@hono/node-server";

import { createApp } from "../../httpApp.js";
import type {
  Criterion,
  State,
  TestResultEntry,
  VerdictEntry,
} from "../../model/schema.js";
import type {
  CommitReader,
  ResolvedCommit,
} from "../../planRegister/registerFetcher.js";
import { GithubFetchError } from "../../planRegister/registerFetcher.js";
import { signViewCookie, VIEW_COOKIE_NAME } from "../viewAuth.js";

const VIEW_TOKEN = "preview-criterion-test-result-check-token";
const NODE = "P9-N001";
const CHECK = "P9-N002";
const TASK = "T100";
const LONG_TEXT = "x".repeat(560);
const RUN_URL =
  "https://github.com/majodali/project-orchestrator-service/actions/runs/9";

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

function criteria(): Criterion[] {
  return Array.from({ length: 20 }, (_, i) => {
    const id = String(i + 1);
    return {
      id,
      text: id === "1" ? LONG_TEXT : `Criterion ${id}.`,
      test: `test-${id}`,
    };
  });
}

function verdicts(): VerdictEntry[] {
  return criteria().map((c) => {
    if (c.id === "7") return { id: c.id, verdict: "not-met", text: "Fails." };
    if (c.id === "14") return { id: c.id, verdict: "not-assessed" };
    return { id: c.id, verdict: "met" };
  });
}

function testResults(): TestResultEntry[] {
  return criteria()
    .filter((c) => c.id !== "14")
    .map((c) => ({
      id: c.id,
      test: c.test!,
      result: c.id === "7" ? "failed" : "passed",
      ranAt: "2026-12-10T11:00:00Z",
      runUrl: RUN_URL,
    }));
}

function stateAt(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      {
        id: NODE,
        kind: "work",
        title: "The node this check reads test results on",
        outcome: "It exists and works.",
        stage: "verifying",
        parent: null,
        repository: "majodali/project-orchestrator-service",
        after: [],
        hold: null,
        start: "auto",
        nextStep: "execute",
        docs: { plan: null, spec: null },
        done: null,
        note: null,
        criteria: criteria(),
      },
      {
        id: CHECK,
        kind: "check",
        title: "Verification of the node above",
        outcome: `${NODE} is verified against its outcome.`,
        stage: "executing",
        parent: NODE,
        repository: "majodali/project-orchestrator-service",
        after: [],
        hold: { kind: "blocked", reason: `${TASK}: criterion 7 was not met.` },
        start: "auto",
        nextStep: "execute",
        docs: { plan: null, spec: null },
        done: null,
        note: null,
      },
    ],
    tasks: [
      {
        id: TASK,
        node: CHECK,
        step: "verify",
        status: "blocked",
        role: "reviewer",
        model: "recorded-model",
        session: null,
        tokens: { in: null, out: null },
        opened: "2026-12-01T10:00:00Z",
        closed: "2026-12-01T12:00:00Z",
        base: null,
        ref: null,
        pr: null,
        summary: "Criterion 7 was not met.",
        notes: null,
        verdicts: verdicts(),
        testResults: testResults(),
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
  evaluate<T>(fn: () => T): Promise<T>;
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
}

/** Ambient, browser-side only: the same choice the other browser
 * checks under this directory make, rather than add the DOM lib to
 * the whole project for one script. */
declare const document: {
  querySelector(selector: string): unknown;
  documentElement: { clientWidth: number; scrollWidth: number };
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

    // 1. A normal viewport: a row with a result beside its verdict, a
    // row with a verdict only, and a row with neither.
    {
      const context = await browser.newContext({
        viewport: { width: 1200, height: 900 },
      });
      await context.addCookies([
        { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
      ]);
      const page = await context.newPage();
      await page.goto(`${base}/view/majodali/project-orchestrator`);
      await page.click(`[data-select="${NODE}"]`);
      await page.waitForFunction(
        (id) => !!document.querySelector(`[data-node-panel-for="${id}"]`),
        NODE,
        { timeout: 5000 },
      );
      const html = await page.content();

      const row1 = html.slice(
        html.indexOf('<tr data-criterion="1"'),
        html.indexOf('<tr data-criterion="10"'),
      );
      check(
        "criterion 1 carries a passed test result beside its met verdict",
        row1.includes('data-criterion-test-result="passed"') &&
          row1.includes('data-criterion-verdict="met"') &&
          row1.includes("passed") &&
          row1.includes("2026-12-10T11:00:00Z"),
      );
      const row7 = html.slice(
        html.indexOf('<tr data-criterion="7"'),
        html.indexOf('<tr data-criterion="8"'),
      );
      check(
        "criterion 7 carries a failed test result beside its not-met verdict",
        row7.includes('data-criterion-test-result="failed"') &&
          row7.includes('data-criterion-verdict="not-met"'),
      );
      const row14 = html.slice(
        html.indexOf('<tr data-criterion="14"'),
        html.indexOf('<tr data-criterion="15"'),
      );
      check(
        "criterion 14 carries a not-assessed verdict and no test result",
        row14.includes('data-criterion-verdict="not-assessed"') &&
          !row14.includes("data-criterion-test-result"),
      );
      await context.close();
    }

    // 2. A phone's width (360x640): no horizontal scroll (criterion 10).
    {
      const context = await browser.newContext({
        viewport: { width: 360, height: 640 },
      });
      await context.addCookies([
        { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
      ]);
      const page = await context.newPage();
      await page.goto(`${base}/view/majodali/project-orchestrator`);
      await page.click(`[data-select="${NODE}"]`);
      await page.waitForFunction(
        (id) => !!document.querySelector(`[data-node-panel-for="${id}"]`),
        NODE,
        { timeout: 5000 },
      );
      const phone = await page.evaluate(() => ({
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
      }));
      check(
        "phone width: the page does not scroll sideways",
        phone.scrollWidth <= phone.clientWidth,
        `scrollWidth=${phone.scrollWidth}, clientWidth=${phone.clientWidth}`,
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
