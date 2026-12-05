/**
 * A hand-run check, against a real browser, of the view's banner for
 * the marker's `unexpected` field when the mirror (node P2-N192) is
 * the one that wrote it, not C5's webhook route (src/webhook/route.ts).
 * `npm test`'s fakes never run `appScript.ts` in a browser, so a
 * rework found this the hard way: `applyUnexpected` read `info.sha`
 * unconditionally, but a `MirrorDivergence` names a `commit` (an
 * `unmirrored-head`) or neither (a `mirror-failed`), so the renderer
 * threw inside the poll's own `.then()`, silently caught by its
 * `.catch()` — no banner, no console error, nothing to notice short of
 * opening a real page. The same pattern `changedSinceCheck.ts` and
 * `decisionContextCheck.ts` use, for the same reason.
 *
 *   npx tsx src/view/preview/mirrorDivergenceBannerCheck.ts
 *
 * It checks, in one browser session, over the version-path poll (no
 * marker URL configured, the fallback `pollVersionPath` every page
 * used before node P2-N025, C3 — the same path `changedSinceCheck.ts`
 * exercises):
 *
 *   1. an `unmirrored-head` divergence shows a banner naming the
 *      commit (short) and the changed paths, without crashing the
 *      page's other polling (criterion 15/16's "reaches the owner");
 *   2. a later poll naming a `mirror-failed` divergence instead
 *      replaces the banner's text with the version and the error;
 *   3. a later poll naming none removes the banner.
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
import { StateStore } from "../../model/store.js";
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
import type {
  StoredVersionMarker,
  VersionMarker,
  VersionMarkerData,
} from "../../marker/s3Marker.js";
import { signViewCookie, VIEW_COOKIE_NAME } from "../viewAuth.js";

const VIEW_TOKEN = "preview-mirror-divergence-banner-check-token";
const OWNER = "majodali";
const REPO = "project-orchestrator";

/** The same shape as the other preview scripts' own copy, kept apart
 * from `test/` for the same reason they are. */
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

/** A marker this script drives directly: `presignedUrl` always fails,
 * so the page never carries `data-marker-url` and every poll runs
 * over `pollVersionPath` (src/view/appScript.ts) — the one path
 * `routes.ts`'s own comment says a page still renders over, "minting
 * the URL failed". `read` answers whatever `current` holds, set by
 * this script between waits to move the exercise from one divergence
 * shape to the next. */
class ScriptedMarker implements VersionMarker {
  current: StoredVersionMarker | null = null;

  async write(): Promise<void> {
    // Not exercised: the mirror's own write path is test/mirror.test.ts's.
  }

  async presignedUrl(): Promise<string> {
    throw new Error("no presigned URL in this check — pollVersionPath only");
  }

  async read(): Promise<StoredVersionMarker | null> {
    return this.current;
  }
}

function stateJson(): string {
  const state: State = {
    schema: 0,
    project: `${OWNER}/${REPO}`,
    nodes: [
      {
        id: "P1-N001",
        kind: "work",
        title: "The root",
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
    ],
    tasks: [],
    decisions: [],
  };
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
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
  evaluate<T, A = undefined>(fn: (arg: A) => T, arg?: A): Promise<T>;
}

/** Ambient, browser-side only, as the other preview scripts declare
 * their own for the same reason: every `evaluate`/`waitForFunction`
 * callback below runs inside the page over CDP, never in this
 * process, but this file is checked against Node's lib (no DOM). */
declare const document: {
  querySelector(
    selector: string,
  ): { getAttribute(name: string): string | null; textContent: string } | null;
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

async function bannerText(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const el = document.querySelector("[data-unexpected-alert]");
    return el ? el.textContent : null;
  });
}

async function bannerKey(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const el = document.querySelector("[data-unexpected-alert]");
    return el ? el.getAttribute("data-unexpected-key") : null;
  });
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = `${OWNER}/${REPO}`;
  delete process.env.MCP_AUTH_TOKEN;

  const repo = new InMemoryRepo();
  const sha = createHash("sha1").update("rev-1").digest("hex");
  repo.setFile(sha, "orchestration/state.json", stateJson());
  repo.heads.set("main", sha);

  const store = new StateStore({ reader: repo, writer: repo });
  const marker = new ScriptedMarker();
  const app = createApp({ view: { reader: repo, store, marker } });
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

    await page.goto(`${base}/view/${OWNER}/${REPO}`);

    // 1. An unmirrored-head divergence (node P2-N192): the banner
    // names the commit and the changed paths, and does not crash —
    // this is exactly the shape that threw before this rework.
    const headCommit = "c".repeat(40);
    const writtenAt: VersionMarkerData["writtenAt"] = new Date(
      "2026-12-05T00:00:00.000Z",
    ).toISOString();
    marker.current = {
      sha: headCommit,
      writtenAt,
      serviceSha: null,
      version: null,
      unexpected: {
        kind: "unmirrored-head",
        version: 7,
        commit: headCommit,
        paths: ["orchestration/state.json"],
        at: writtenAt,
      },
    };
    await page.waitForFunction(
      () => !!document.querySelector("[data-unexpected-alert]"),
      undefined,
      { timeout: 8000 },
    );
    const text1 = await bannerText(page);
    check(
      "an unmirrored-head divergence shows a banner naming the commit and the paths",
      text1 !== null &&
        text1.indexOf(headCommit.slice(0, 7)) !== -1 &&
        text1.indexOf("orchestration/state.json") !== -1,
      String(text1),
    );

    // 2. A later poll names a mirror-failed divergence instead: the
    // banner's text and key both move to the new shape.
    const key1 = await bannerKey(page);
    marker.current = {
      sha: headCommit,
      writtenAt,
      serviceSha: null,
      version: null,
      unexpected: {
        kind: "mirror-failed",
        version: 9,
        error: "simulated: could not mirror version 9",
        at: writtenAt,
      },
    };
    await page.waitForFunction(
      (previousKey) => {
        const el = document.querySelector("[data-unexpected-alert]");
        return !!el && el.getAttribute("data-unexpected-key") !== previousKey;
      },
      key1,
      { timeout: 8000 },
    );
    const text2 = await bannerText(page);
    check(
      "a mirror-failed divergence replaces the banner with the version and the error",
      text2 !== null &&
        text2.indexOf("9") !== -1 &&
        text2.indexOf("simulated: could not mirror version 9") !== -1,
      String(text2),
    );

    // 3. A later poll naming none removes the banner.
    marker.current = {
      sha: headCommit,
      writtenAt,
      serviceSha: null,
      version: null,
      unexpected: null,
    };
    await page.waitForFunction(
      () => !document.querySelector("[data-unexpected-alert]"),
      undefined,
      { timeout: 8000 },
    );
    check("a poll naming no divergence removes the banner", true);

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
