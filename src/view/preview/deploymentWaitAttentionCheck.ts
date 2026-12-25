/**
 * A hand-run check of child B's own three criteria (P5-N096 child B,
 * "A waiting deployment in your queue and marked on its node"; D592)
 * against a real browser — the same pattern `deploymentWaitCheck.ts`
 * uses for child A's plan-page section, and `ownerQueueCheck.ts` uses
 * for the owner's queue.
 *
 *   npx tsx src/view/preview/deploymentWaitAttentionCheck.ts
 *
 * It serves a fixture with a parent node (P1-N001) and two children
 * (P1-N002 and P1-N003, both already `done`), and seeds three
 * deployment waits straight into the journal, as `deploymentWaitCheck.ts`
 * does: one whose head commit a `merge-watch` line names P1-N002, one
 * whose head commit names no node, and one whose head commit a
 * `merge-watch` line names P1-N003 but which a `deployment-wait-cleared`
 * line then closes. It checks, over one page load:
 *
 *   1. the owner's queue carries a fourth group, "Deployments waiting
 *      for your approval", with its own `data-queue-count`, counting
 *      the two still-open waits, the cleared one left out (criterion
 *      1);
 *   2. the matched wait's queue row names and links P1-N002; the
 *      unmatched one is a plain row, no link; the node's own full
 *      page carries the same line while the wait stands (criterion
 *      2; the panel's own copy is best-effort, read in the same
 *      round trip as an unrelated reason when one applies, so it is
 *      not asserted here against a plain `done` node with none —
 *      test/viewNodePanel.test.ts pins that no-extra-read behaviour);
 *   3. the matched node's tree row carries the needs-you mark
 *      (`data-attention`), the "needs you" chip's own count and
 *      dropdown list include it, and — read from the tree's own
 *      skeleton API, the mechanism the live patch (node P5-N037)
 *      runs on — the ancestor's own `below.owner` count moves with it
 *      (criterion 3);
 *   4. once a `deployment-wait-cleared` line closes a wait, the node
 *      it had matched (P1-N003) carries the mark no longer: no
 *      `data-attention` on its tree row, no count in the chip, and
 *      the skeleton's own `own.owner` back to 0 (criterion 4, the
 *      rework of T1150, which found the mark shown present but never
 *      shown gone once a wait clears).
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
import type { State } from "../../model/schema.js";
import type {
  CommitReader,
  ResolvedCommit,
} from "../../planRegister/registerFetcher.js";
import { GithubFetchError } from "../../planRegister/registerFetcher.js";
import { signViewCookie, VIEW_COOKIE_NAME } from "../viewAuth.js";

const VIEW_TOKEN = "preview-deployment-wait-attention-check-token";
const OWNER = "majodali";
const REPO = "project-orchestrator";
const DEPLOY_REPO = "majodali/project-orchestrator-service";
const MATCHED_SHA = "d".repeat(40);
const UNMATCHED_SHA = "e".repeat(40);
const CLEARED_SHA = "f".repeat(40);
const PARENT_ID = "P1-N001";
const NODE_ID = "P1-N002";
const CLEARED_NODE_ID = "P1-N003";

/** The same shape as `test/support/view.ts`'s `FakeRepository`, kept
 * apart from `test/` for the reason `ownerActionsCheck.ts`'s own copy
 * gives. */
class InMemoryRepo implements CommitReader {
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
}

function fixtureState(): State {
  return {
    schema: 0,
    project: `${OWNER}/${REPO}`,
    nodes: [
      {
        id: PARENT_ID,
        kind: "work",
        title: "The parent of the matched node",
        outcome: "It exists and works.",
        stage: "broken-down",
        parent: null,
        repository: null,
        after: [],
        hold: null,
        start: "auto",
        nextStep: "execute",
        docs: { plan: null, spec: null },
        done: null,
        note: null,
      },
      {
        id: NODE_ID,
        kind: "work",
        title: "A node whose merge is matched by a standing wait",
        outcome: "It exists and works.",
        stage: "done",
        parent: PARENT_ID,
        repository: null,
        after: [],
        hold: null,
        start: "auto",
        nextStep: "execute",
        docs: { plan: null, spec: null },
        done: "2026-12-07",
        note: null,
      },
      {
        id: CLEARED_NODE_ID,
        kind: "work",
        title: "A node whose standing wait a cleared line has closed",
        outcome: "It exists and works.",
        stage: "done",
        parent: PARENT_ID,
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
  };
}

function stateJson(state: State): string {
  return JSON.stringify(state, null, 2) + "\n";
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
    JSON.stringify({
      event: "deployment-wait",
      ts: "2026-12-07T07:00:00Z",
      repository: DEPLOY_REPO,
      runId: "3",
      workflow: "Ops apply",
      environment: "operations",
      sha: CLEARED_SHA,
      url: `https://github.com/${DEPLOY_REPO}/actions/runs/3`,
    }),
    JSON.stringify({
      event: "merge-watch",
      ts: "2026-12-07T06:55:00Z",
      repository: DEPLOY_REPO,
      sha: CLEARED_SHA,
      pr: `${DEPLOY_REPO}#8`,
      node: CLEARED_NODE_ID,
      task: null,
      session: null,
    }),
    JSON.stringify({
      event: "deployment-wait-cleared",
      ts: "2026-12-07T07:15:00Z",
      repository: DEPLOY_REPO,
      runId: "3",
      status: "completed",
      conclusion: "success",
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
  evaluate<T, A = undefined>(fn: (arg: A) => T, arg?: A): Promise<T>;
}

/** Ambient, browser-side only, as the other preview scripts declare
 * their own for the same reason. */
interface AmbientElement {
  textContent: string | null;
  hasAttribute(name: string): boolean;
  getAttribute(name: string): string | null;
}
declare const document: {
  querySelector(selector: string): AmbientElement | null;
};
declare function fetch(url: string): Promise<{ json(): Promise<unknown> }>;

let failed = false;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) {
    console.log(`PASS — ${name}${detail ? `: ${detail}` : ""}`);
  } else {
    failed = true;
    console.error(`FAIL — ${name}${detail ? `: ${detail}` : ""}`);
  }
}

interface SkeletonNodeShape {
  id: string;
  status: string;
  own: { owner: number };
  below: { owner: number };
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = `${OWNER}/${REPO}`;
  delete process.env.MCP_AUTH_TOKEN;

  const NOW = new Date("2026-12-07T10:00:00.000Z");
  const repo = new InMemoryRepo();
  const sha = createHash("sha1")
    .update("deployment-wait-attention-check")
    .digest("hex");
  repo.setFile(sha, "orchestration/state.json", stateJson(fixtureState()));
  repo.setFile(sha, journalPathFor(NOW), journalText());
  repo.heads.set("main", sha);

  const app = createApp({ view: { reader: repo, now: () => NOW } });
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
      viewport: { width: 1600, height: 1000 },
    });
    await context.addCookies([
      { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
    ]);
    const page = await context.newPage();
    const res = await page.goto(`${base}/view/${OWNER}/${REPO}`);
    check(
      "the tree page loads",
      res?.status() === 200,
      `status=${res?.status()}`,
    );

    const html = await page.content();

    // 1. The owner's queue carries a fourth group, counting both
    // waits.
    const queueCount = await page.evaluate(() => {
      const el = document.querySelector('[data-queue-count="deployments"]');
      return el && el.textContent !== null ? Number(el.textContent) : -1;
    });
    check(
      'the owner\'s queue carries "Deployments waiting for your approval", counting both waits',
      queueCount === 2,
      String(queueCount),
    );

    // 2. The matched wait's queue row names and links P1-N002; the
    // unmatched one is a plain row, no link.
    const queueRowsLinkMatched = await page.evaluate((id: string) => {
      return (
        document.querySelector(
          `[data-queue-list="deployments"] [data-select="${id}"]`,
        ) !== null
      );
    }, NODE_ID);
    check(
      "the matched wait's queue row names and links P1-N002",
      queueRowsLinkMatched,
    );
    const deploymentsGroup = html.slice(
      html.indexOf('data-queue-group="deployments"'),
      html.indexOf(
        "</section>",
        html.indexOf('data-queue-group="deployments"'),
      ),
    );
    const selectTargets = [
      ...deploymentsGroup.matchAll(/data-select="([^"]*)"/g),
    ].map((m) => m[1]);
    check(
      "the unmatched wait's queue row carries no node link of its own",
      deploymentsGroup.includes(DEPLOY_REPO) &&
        selectTargets.length === 1 &&
        selectTargets[0] === NODE_ID,
      JSON.stringify(selectTargets),
    );

    // The node's own full page carries the same line while the wait
    // stands, as it already shows its failed watches.
    const pageRes = await page.goto(
      `${base}/view/${OWNER}/${REPO}/node/${NODE_ID}`,
    );
    check(
      "the node's own page loads",
      pageRes?.status() === 200,
      `status=${pageRes?.status()}`,
    );
    const nodePageHtml = await page.content();
    check(
      "the node's own page carries the deployment-wait line",
      nodePageHtml.includes("data-deployment-wait=") &&
        nodePageHtml.includes("Ops apply"),
    );

    // 3. The matched node's tree row carries the needs-you mark, the
    // chip's own count and list include it, and the ancestor's own
    // below.owner count moves with it.
    await page.goto(`${base}/view/${OWNER}/${REPO}`);
    const rowAttention = await page.evaluate((id: string) => {
      const row = document.querySelector(`li[data-node="${id}"]`);
      return row ? row.hasAttribute("data-attention") : false;
    }, NODE_ID);
    check(
      "the matched node's tree row carries the needs-you mark",
      rowAttention,
    );

    const chipCount = await page.evaluate(() => {
      const el = document.querySelector("[data-count-owner]");
      return el ? el.getAttribute("data-count-owner") : null;
    });
    check(
      'the "needs you" chip counts the matched, done node',
      chipCount === "1",
      String(chipCount),
    );
    const chipListNamesMatched = await page.evaluate((id: string) => {
      const list = document.querySelector('[data-chip-list="owner"]');
      return (
        !!list && list.textContent !== null && list.textContent.includes(id)
      );
    }, NODE_ID);
    check(
      'the "needs you" chip\'s own dropdown list names the matched node',
      chipListNamesMatched,
    );

    const skeleton = (await page.evaluate(
      (owner: string) =>
        fetch(`/view/${owner}/project-orchestrator/api/tree`).then((r) =>
          r.json(),
        ),
      OWNER,
    )) as { nodes: SkeletonNodeShape[] };
    const matched = skeleton.nodes.find((n) => n.id === NODE_ID);
    const parent = skeleton.nodes.find((n) => n.id === PARENT_ID);
    check(
      "the skeleton's own matched node is done, and counts in its own owner total",
      matched?.status === "done" && matched.own.owner === 1,
      JSON.stringify(matched),
    );
    check(
      "the ancestor's own below.owner count moves with the wait (P5-N037)",
      parent !== undefined && parent.below.owner >= 1,
      JSON.stringify(parent),
    );

    // 4. Criterion 4's rework (T1150): once a deployment-wait-cleared
    // line closes a wait, the node it had matched carries the mark no
    // longer.
    const clearedRowAttention = await page.evaluate((id: string) => {
      const row = document.querySelector(`li[data-node="${id}"]`);
      return row ? row.hasAttribute("data-attention") : false;
    }, CLEARED_NODE_ID);
    check(
      "the cleared node's tree row carries no needs-you mark, once its wait has closed",
      !clearedRowAttention,
    );
    const chipListNamesCleared = await page.evaluate((id: string) => {
      const list = document.querySelector('[data-chip-list="owner"]');
      return (
        !!list && list.textContent !== null && list.textContent.includes(id)
      );
    }, CLEARED_NODE_ID);
    check(
      'the "needs you" chip\'s own dropdown list leaves the cleared node out',
      !chipListNamesCleared,
    );
    const cleared = skeleton.nodes.find((n) => n.id === CLEARED_NODE_ID);
    check(
      "the skeleton's own cleared node is done, and counts nothing in its own owner total",
      cleared?.status === "done" && cleared.own.owner === 0,
      JSON.stringify(cleared),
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
