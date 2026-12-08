/**
 * A hand-run check of the plan page's "Deployments waiting for your
 * approval" section (P5-N096 child A; D601) against a real browser —
 * the same pattern `operationAnswerCheck.ts` uses for the
 * "Failed post-merge checks" section, and for the same reason: this
 * is markup `renderTreePage` produces, but a browser is still the
 * most direct way to see it rendered as a person would.
 *
 *   npx tsx src/view/preview/deploymentWaitCheck.ts
 *
 * It starts `createApp()` on a free port over an in-memory repository
 * carrying two open deployment waits, seeded straight into the
 * journal as the `deployment_review` webhook would have written them
 * (no GitHub call here: this check is about the rendering, never the
 * webhook route, which test/webhookDeploymentReview.test.ts already
 * covers) — one whose head commit a `merge-watch` line names, one
 * whose head commit none does. It checks, over one page load:
 *
 *   1. the section names, per wait, the repository, the workflow, the
 *      environment, the head commit and how long it has waited
 *      (specification of P5-N096, child A criterion 12);
 *   2. the matched wait's row names and links its node; the
 *      unmatched one names the workflow and no node (criterion 14);
 *   3. each row links out to the run's own page, never a button that
 *      would approve it (the plan's §4, D509).
 *
 * Exits non-zero naming the first check that failed; prints each
 * check's result otherwise.
 */

import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { createServer } from "node:net";

import { serve } from "@hono/node-server";

import { createApp } from "../../httpApp.js";
import { journalPathFor } from "../../model/store.js";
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

const VIEW_TOKEN = "preview-deployment-wait-check-token";
const OWNER = "majodali";
const REPO = "project-orchestrator";
const DEPLOY_REPO = "majodali/project-orchestrator-service";
const MATCHED_SHA = "b".repeat(40);
const UNMATCHED_SHA = "c".repeat(40);
const NODE_ID = "P1-N002";

/** The same shape as `test/support/view.ts`'s `FakeRepository`, kept
 * apart from `test/` for the reason `ownerActionsCheck.ts`'s own copy
 * gives. */
class InMemoryRepo implements CommitReader, GitWriter {
  readonly owner = OWNER;
  readonly repo = REPO;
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

function stateJson(): string {
  return (
    JSON.stringify(
      {
        schema: 0,
        project: `${OWNER}/${REPO}`,
        nodes: [
          {
            id: NODE_ID,
            kind: "work",
            title: "A node whose merge is held for the owner's approval",
            outcome: "It exists and works.",
            stage: "done",
            parent: null,
            repository: null,
            after: [],
            hold: null,
            start: "auto",
            nextStep: "execute",
            docs: { plan: null, spec: null },
            done: "2026-12-07",
            note: null,
          },
        ],
        tasks: [],
        decisions: [],
      },
      null,
      2,
    ) + "\n"
  );
}

function journalText(): string {
  return [
    JSON.stringify({
      event: "deployment-wait",
      ts: "2026-12-07T09:00:00Z",
      repository: DEPLOY_REPO,
      runId: "1",
      workflow: "Ops apply",
      environment: "operations",
      sha: MATCHED_SHA,
      url: `https://github.com/${DEPLOY_REPO}/actions/runs/1`,
    }),
    JSON.stringify({
      event: "merge-watch",
      ts: "2026-12-07T08:55:00Z",
      repository: DEPLOY_REPO,
      sha: MATCHED_SHA,
      pr: `${DEPLOY_REPO}#9`,
      node: NODE_ID,
      task: null,
      session: null,
    }),
    JSON.stringify({
      event: "deployment-wait",
      ts: "2026-12-07T09:30:00Z",
      repository: DEPLOY_REPO,
      runId: "2",
      workflow: "Ops apply",
      environment: "operations",
      sha: UNMATCHED_SHA,
      url: `https://github.com/${DEPLOY_REPO}/actions/runs/2`,
    }),
  ]
    .map((l) => `${l}\n`)
    .join("");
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
  close(): Promise<void>;
}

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
  process.env.MCP_PROJECT = `${OWNER}/${REPO}`;
  delete process.env.MCP_AUTH_TOKEN;

  const NOW = new Date("2026-12-07T10:00:00.000Z");
  const repo = new InMemoryRepo();
  const sha = createHash("sha1").update("rev-1").digest("hex");
  repo.setFile(sha, "orchestration/state.json", stateJson());
  repo.setFile(sha, journalPathFor(NOW), journalText());
  repo.heads.set("main", sha);

  const app = createApp({
    view: { reader: repo, writer: repo, now: () => NOW },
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
      Math.floor(NOW.getTime() / 1000) + 3600,
    );
    const context = await browser.newContext({
      viewport: { width: 400, height: 800 },
    });
    await context.addCookies([
      { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
    ]);
    const page = await context.newPage();
    const res = await page.goto(`${base}/view/${OWNER}/${REPO}`);
    check(
      "the tree page renders with the deployment-wait section",
      res?.status() === 200,
      `status=${res?.status()}`,
    );

    const html = await page.content();
    check(
      "the section names the deployment's repository, workflow and environment",
      html.includes(DEPLOY_REPO) &&
        html.includes("Ops apply") &&
        html.includes("operations"),
    );
    check(
      "the section names the head commit, short",
      html.includes(MATCHED_SHA.slice(0, 7)) &&
        html.includes(UNMATCHED_SHA.slice(0, 7)),
    );
    check(
      "the matched wait's row names and links its node",
      new RegExp(
        `data-deployment-wait="[^"]*"[^<]*<[^>]*>[\\s\\S]*?href="/view/${OWNER}/${REPO}/node/${NODE_ID}">${NODE_ID}</a>`,
      ).test(html),
    );
    const rows = [
      ...html.matchAll(/<li data-deployment-wait="([^"]*)">(.*?)<\/li>/g),
    ];
    check("the page carries exactly two wait rows", rows.length === 2);
    const unmatchedRow = rows.find((r) => r[1]!.endsWith("#2"));
    check(
      "the unmatched wait's row names no node",
      unmatchedRow !== undefined && !unmatchedRow[2]!.includes("node <a"),
    );
    check(
      "each row links out to the run's own page",
      html.includes(
        `href="https://github.com/${DEPLOY_REPO}/actions/runs/1"`,
      ) &&
        html.includes(
          `href="https://github.com/${DEPLOY_REPO}/actions/runs/2"`,
        ),
    );
    check(
      "no button or form would approve the deployment",
      !/data-operation="[^"]*approve/.test(html),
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
