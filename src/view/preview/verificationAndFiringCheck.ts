/**
 * A hand-run check, against a real browser, of node P5-N100's three
 * browser-covered criteria: 1 (a verification stays out of the tree,
 * and the row and the panel say where it stands in plain words), 3
 * (the panel shows each offered step's own firing), and 4 (a step
 * fired with no session carries a "Fire again" button, and pressing
 * it is journalled as the owner's). The same pattern
 * `decisionContextCheck.ts` and `ownerActionsCheck.ts` use.
 *
 *   npx tsx src/view/preview/verificationAndFiringCheck.ts
 *
 * It checks, in one browser session:
 *
 *   1. a check child offering `verify` with no task open yet carries
 *      no row of its own (hidden from the tree), while its parent's
 *      row carries `data-verify-status="waiting"` and its panel says
 *      "Waiting for a reviewer.";
 *   2. a node whose own step was fired and answered a session shows
 *      the session's own link in the panel;
 *   3. a check child's own step fired with no session shows "no
 *      session started" on the parent's panel, naming the check
 *      child, with a "Fire again" button;
 *   4. pressing it re-fires that exact node and step, and the result
 *      — a session started — replaces the button's own status text,
 *      with the press's own `fired` journal line naming the owner
 *      ("the owner, in the view"), never a session.
 *
 * Exits non-zero naming the first check that failed; prints each
 * check's result otherwise.
 */

import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { createServer } from "node:net";

import { serve } from "@hono/node-server";

import { createApp } from "../../httpApp.js";
import type { FireResponse } from "../../fire/client.js";
import type { FireRuntime } from "../../fire/run.js";
import type { State } from "../../model/schema.js";
import { journalPathFor, StateStore } from "../../model/store.js";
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

const VIEW_TOKEN = "preview-verification-firing-check-token";

/** The same shape as `decisionContextCheck.ts`'s own copy. */
class InMemoryRepo implements CommitReader, GitWriter {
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

const FIRE_SETTINGS = JSON.stringify({
  fire: {
    enabled: true,
    repositories: {
      "majodali/project-orchestrator": {
        implementer: { trig: "trig_impl", secret: "fire/impl" },
        reviewer: { trig: "trig_review", secret: "fire/review" },
      },
    },
  },
});

function stateAt(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      {
        id: "P1-N001",
        kind: "work",
        title: "The node under review",
        outcome: "It exists and works.",
        stage: "verifying",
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
        id: "P1-N002",
        kind: "check",
        title: "Verification of the node under review",
        outcome: "It exists and works.",
        stage: "specified",
        parent: "P1-N001",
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
        id: "P2-N001",
        kind: "work",
        title: "The node that was fired and answered a session",
        outcome: "It exists and works.",
        stage: "specified",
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
    ],
    tasks: [],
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
  textContent(selector: string): Promise<string | null>;
  getAttribute(selector: string, name: string): Promise<string | null>;
  isVisible(selector: string): Promise<boolean>;
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
}

declare const document: {
  querySelector(selector: string): { textContent: string | null } | null;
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

function isoNow(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = "majodali/project-orchestrator";
  delete process.env.MCP_AUTH_TOKEN;

  const repo = new InMemoryRepo();
  const sha = createHash("sha1").update("rev-1").digest("hex");
  repo.setFile(sha, "orchestration/state.json", stateJson(stateAt()));
  repo.setFile(sha, "orchestration/orchestrator.json", FIRE_SETTINGS);
  const ts1 = "2026-12-01T18:00:00Z";
  const ts2 = "2026-12-01T19:00:00Z";
  repo.setFile(
    sha,
    journalPathFor(new Date()),
    [
      // 2: P2-N001's own execute, answered a session.
      JSON.stringify({
        ts: ts1,
        event: "fired",
        node: "P2-N001",
        step: "execute",
        task: "trig_impl",
        session: null,
      }),
      JSON.stringify({
        ts: ts1,
        event: "fired-session",
        node: "P2-N001",
        step: "execute",
        task: "trig_impl",
        sessionId: "session_firstFire0123456",
        sessionUrl: "https://claude.ai/code/session_firstFire0123456",
      }),
      // 3: the check child's own verify, fired with no session.
      JSON.stringify({
        ts: ts2,
        event: "fired",
        node: "P1-N002",
        step: "verify",
        task: "trig_review",
        session: null,
      }),
      JSON.stringify({
        ts: ts2,
        event: "fire-no-session",
        node: "P1-N002",
        step: "verify",
        task: "trig_review",
        reason: "no-session-id",
        status: null,
        detail: "the endpoint answered with no session identifier",
      }),
    ].join("\n"),
  );
  repo.heads.set("main", sha);
  const store = new StateStore({ reader: repo, writer: repo });

  const fireCalls: { trigId: string }[] = [];
  const fire: FireRuntime = {
    settingsReader: repo,
    getToken: async () => "sk-ant-oat01-fake",
    fire: async (trigId): Promise<FireResponse> => {
      fireCalls.push({ trigId });
      return {
        type: "routine_fire",
        claudeCodeSessionId: "session_firedAgain012345",
        claudeCodeSessionUrl: "https://claude.ai/code/session_firedAgain012345",
      };
    },
    now: () => new Date(isoNow()),
  };
  const app = createApp({
    view: { reader: repo, store, now: () => new Date(), fire },
  });

  const port = await freePort();
  const server = serve({ fetch: app.fetch, port });
  const base = `http://127.0.0.1:${port}`;

  const require = createRequire(import.meta.url);
  const { chromium } = require("playwright") as { chromium: Chromium };
  const browser = await chromium.launch();
  const cookieValue = signViewCookie(
    VIEW_TOKEN,
    Math.floor(Date.now() / 1000) + 3600,
  );

  try {
    const context = await browser.newContext({
      viewport: { width: 1200, height: 800 },
    });
    await context.addCookies([
      { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
    ]);
    const page = await context.newPage();
    await page.goto(`${base}/view/majodali/project-orchestrator?open=all`);

    // 1: the check child carries no row; the parent's row and panel
    // say "waiting" in plain words.
    const checkRowVisible = await page.isVisible('li[data-node="P1-N002"]');
    check(
      "a check child offering verify with no task open has no row of its own",
      !checkRowVisible,
    );
    const rowStatus = await page.getAttribute(
      'li[data-node="P1-N001"]',
      "data-verify-status",
    );
    check(
      'the parent\'s row carries data-verify-status="waiting"',
      rowStatus === "waiting",
      String(rowStatus),
    );
    const rowTitle = await page.getAttribute(
      'li[data-node="P1-N001"]',
      "title",
    );
    check(
      "...with the plain word in its title",
      rowTitle === "waiting for a reviewer",
      String(rowTitle),
    );

    await page.click('a[data-select="P1-N001"]');
    await page.waitForFunction(
      () => !!document.querySelector("[data-verify-status]"),
      undefined,
      { timeout: 5000 },
    );
    const panelWaiting = await page.textContent(
      "[data-panel-criteria] [data-verify-status]",
    );
    check(
      "the panel says 'Waiting for a reviewer.'",
      (panelWaiting ?? "").indexOf("Waiting for a reviewer.") !== -1,
      panelWaiting ?? "",
    );

    // 3: the check child's own fire, with no session, named on the
    // parent's panel, with a "Fire again" button.
    await page.waitForFunction(
      () => !!document.querySelector("[data-fire-of]"),
      undefined,
      { timeout: 5000 },
    );
    const firingText = await page.textContent("[data-panel-firing]");
    check(
      "the panel names the check child's own fire, with no session",
      (firingText ?? "").indexOf("P1-N002") !== -1 &&
        (firingText ?? "").indexOf("no session started") !== -1,
      firingText ?? "",
    );
    const fireAgainVisible = await page.isVisible(
      'form[data-fire-again-form="P1-N002:verify"] button',
    );
    check("...with a 'Fire again' button", fireAgainVisible);

    // 4: pressing it re-fires exactly that node and step, journalled
    // as the owner, and the button's own status replaces the old text.
    await page.click('form[data-fire-again-form="P1-N002:verify"] button');
    await page.waitForFunction(
      () => {
        const el = document.querySelector(
          'form[data-fire-again-form="P1-N002:verify"] [data-action-status]',
        );
        return !!el && (el.textContent ?? "").indexOf("session started") !== -1;
      },
      undefined,
      { timeout: 5000 },
    );
    check(
      "pressing 'Fire again' re-fires that node and step",
      fireCalls.length === 1 && fireCalls[0]!.trigId === "trig_review",
      JSON.stringify(fireCalls),
    );
    const journalNow =
      repo.files
        .get(repo.heads.get("main")!)
        ?.get(journalPathFor(new Date())) ?? "";
    const firedLines = journalNow
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter(
        (l) =>
          l.event === "fired" && l.node === "P1-N002" && l.step === "verify",
      );
    check(
      "the press's own fired line is journalled as the owner, never a session",
      firedLines.length === 2 &&
        firedLines[1]!.session === "the owner, in the view",
      JSON.stringify(firedLines),
    );

    // 2: a node whose own step was fired and answered a session shows
    // the session's own link.
    await page.click('a[data-select="P2-N001"]');
    await page.waitForFunction(
      () => !!document.querySelector("[data-fire-outcome]"),
      undefined,
      { timeout: 5000 },
    );
    const sessionLinkHref = await page.getAttribute(
      '[data-fire-of="P2-N001"] a',
      "href",
    );
    check(
      "a node fired and answered a session shows the session's own link",
      sessionLinkHref === "https://claude.ai/code/session_firstFire0123456",
      String(sessionLinkHref),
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
