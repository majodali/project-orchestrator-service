/**
 * A hand-run check of the node panel's pull request check state (node
 * P5-N036, criterion 5's browser check), against a real browser.
 * `test/viewNodePanel.test.ts` covers the HTML the server renders;
 * this is the one check that needs a DOM: `appScript.ts`'s
 * node-select fetch (the panel is background-fetched and injected on
 * a click, never server-rendered with the tree page itself), which
 * vitest's fakes never run, the same reason `dependencyHighlightCheck.ts`
 * and `ownerActionsCheck.ts` are hand-run scripts too.
 *
 *   npx tsx src/view/preview/pullRequestCheckStateCheck.ts
 *
 * Serves one node in `verifying`, one closed task naming a pull
 * request GitHub reports as conflicting with its base branch and
 * carrying one failing check, then in one browser session: selects
 * the node, waits for its panel, and checks the panel names the pull
 * request's status, its failing check, and why it cannot be merged —
 * and that the same words sit beside the `accept-review` button
 * before it is ever pressed, with the button itself still offered.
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
  PullRequestDetails,
  PullRequestDetailsAnswer,
} from "../../planRegister/pullRequestDetails.js";
import type {
  CommitReader,
  ResolvedCommit,
} from "../../planRegister/registerFetcher.js";
import { GithubFetchError } from "../../planRegister/registerFetcher.js";
import { signViewCookie, VIEW_COOKIE_NAME } from "../viewAuth.js";

const VIEW_TOKEN = "preview-pull-request-check-state-check-token";
const PR = "majodali/project-orchestrator-service#42";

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

/** A pull request detail reader fixed to one answer: GitHub names the
 * single pull request this check's node carries as conflicting with
 * its base branch, with one failing check — the same shape
 * `test/support/view.ts`'s `FakePullRequestDetails` answers, kept
 * apart from `test/` for the reason `InMemoryRepo` above is. */
class FixedPullRequestDetails implements PullRequestDetails {
  async describe(refs: readonly string[]): Promise<PullRequestDetailsAnswer> {
    return {
      readable: refs.map((ref) => ({
        ref,
        repository: "majodali/project-orchestrator-service",
        number: 42,
        title: "The part to build",
        description: "",
        headSha: "e".repeat(40),
        open: true,
        merged: false,
        mergeable: false,
        mergeableState: "dirty",
        mergeCommitSha: null,
        checks: [{ name: "lint", conclusion: "failure" }],
      })),
      unreadable: [],
    };
  }
}

function stateAt(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      {
        id: "P9-N001",
        kind: "work",
        title: "The node this check reads a pull request's state on",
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
      },
    ],
    tasks: [
      {
        id: "T001",
        node: "P9-N001",
        step: "execute",
        status: "closed",
        role: "implementer",
        model: "recorded-model",
        session: null,
        tokens: { in: null, out: null },
        opened: "2026-12-01T10:00:00Z",
        closed: "2026-12-01T12:00:00Z",
        base: null,
        ref: "abc1234",
        pr: PR,
        summary: "Built the part.",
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
  content(): Promise<string>;
  isDisabled(selector: string): Promise<boolean>;
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
}

/** Ambient, browser-side only: every `page.waitForFunction` callback
 * below runs inside the page over CDP, never in this process, but
 * this file is checked against Node's lib (no DOM), so `document` is
 * declared loosely here rather than adding the DOM lib to the whole
 * project for one script (the same choice `selfUpdateCheck.ts`,
 * `ownerActionsCheck.ts` and `dependencyHighlightCheck.ts` make). */
declare const document: {
  querySelector(selector: string): unknown;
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

  const app = createApp({
    view: { reader: repo, pullRequestDetails: new FixedPullRequestDetails() },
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
      Math.floor(Date.now() / 1000) + 3600,
    );
    const context = await browser.newContext({
      viewport: { width: 1200, height: 800 },
    });
    await context.addCookies([
      { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
    ]);
    const page = await context.newPage();
    await page.goto(`${base}/view/majodali/project-orchestrator`);

    // Selects the node: the panel is fetched in the background and
    // injected beside the tree (appScript.ts), never server-rendered
    // with this page.
    await page.click('[data-select="P9-N001"]');
    await page.waitForFunction(
      () => !!document.querySelector('[data-node-panel-for="P9-N001"]'),
      undefined,
      { timeout: 5000 },
    );

    const html = await page.content();

    check(
      "the panel names the pull request and its open status",
      html.includes(`data-pull-request="${PR}"`) &&
        html.includes('data-pr-status="open"'),
    );
    check(
      "the panel shows the failing check at its head",
      html.includes("lint: failure"),
    );
    check(
      "the panel says the pull request cannot be merged, and why",
      html.includes('data-pr-mergeable="false"') &&
        html.includes("cannot be merged: it conflicts with its base branch"),
    );
    check(
      "the same words sit beside the accept-review action, before it is pressed",
      html.includes('data-action-sentence="accept-review"') &&
        html.includes(
          `${PR} cannot be merged yet: it conflicts with its base branch`,
        ),
    );
    const buttonDisabled = await page.isDisabled(
      'form[data-node-action="accept-review"] button[type="submit"]',
    );
    check(
      "the action is not removed: the owner may still press it",
      !buttonDisabled,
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
