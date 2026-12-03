/**
 * A hand-run check of the tree's attention marks kept current by a
 * background patch, with no reload (node P5-N037; `patchFromSkeleton`
 * and `patchRow` in ../appScript.ts) — the same pattern
 * `treeSkeletonCheck.ts` and `nextAttentionCheck.ts` use, and for the
 * same reason: this is DOM behaviour `appScript.ts` runs in a
 * browser, which `npm test`'s fakes never execute.
 *
 *   npx tsx src/view/preview/attentionPatchCheck.ts
 *
 * It starts `createApp()` on a free port over an in-memory repository
 * this script can move the head of, with a clock it can move too, so
 * it can simulate a commit and the passage of time without touching
 * GitHub (read-only: this check makes no write). Over one root with
 * four children — one of them, P1-N013, with its own child P1-N014,
 * already carrying D222's quasi flag before P1-N013 gets its own —
 * it checks, in one browser session:
 *
 *   1. a commit where one child starts to need the owner (a hold
 *      added), one stops (a hold removed), one starts running (an
 *      open task) and one finishes (a task closes) is picked up by
 *      the open tree page with no reload; every row's own
 *      `data-attention` mark and the root's below-counts flags, after
 *      the patch, equal what a fresh load of the same commit shows
 *      (criterion 1);
 *   2. `[data-next-attention]` reaches the child that newly needs the
 *      owner, read from the patched mark, not a stale one (criterion 2);
 *   3. the child that finished carries D222's quasi flag at once, even
 *      though its own child already carries one, and a further commit
 *      once the quasi window has passed lapses it, again with no
 *      reload and again equal to a fresh load (criterion 3);
 *   4. none of this falls back to a whole-page fetch: every update is
 *      answered by the skeleton alone, and its own bytes — unaffected
 *      by this node, which touches no field of ../treeSkeleton.ts —
 *      are printed and recorded in the pull request (criterion 4).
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

const VIEW_TOKEN = "preview-attention-patch-check-token";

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

const BASE_TIME = Date.parse("2026-12-01T12:00:00Z");

/** `timestamp`'s own format (schema.ts): no milliseconds, unlike
 * `Date.prototype.toISOString()`. */
function isoSeconds(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** One root with four children, each exercising one of criterion 1's
 * four transitions between `revision` 1 and 2: P1-N010 starts needing
 * the owner (a hold added), P1-N011 stops (a hold removed), P1-N012
 * starts running (an open task) and P1-N013 finishes (a task closes,
 * at `BASE_TIME`, D222's own window). P1-N013 also carries its own
 * child, P1-N014, already quasi (`questioned`) from revision 1
 * onward: at revision 2, when P1-N013's own flag newly appears, a
 * descendant already carries one — the exact case `patchOwnQuasi`'s
 * unscoped lookup reached into instead of creating P1-N013's own
 * (criterion 3's nested case). `revision` 3 changes nothing but the
 * root's title, to carry a fresh commit once the quasi window over
 * P1-N013 has passed. */
function stateAt(revision: number): State {
  const leaf = (
    id: string,
    title: string,
    extra: Partial<State["nodes"][number]> = {},
  ): State["nodes"][number] => ({
    id,
    kind: "work",
    title,
    outcome: `${title} exists and works.`,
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
    ...extra,
  });
  const gatedFromRevision2 =
    revision >= 2 ? { hold: { kind: "gated" as const, reason: "review" } } : {};
  const gatedUntilRevision2 =
    revision === 1
      ? { hold: { kind: "gated" as const, reason: "review" } }
      : {};
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      {
        id: "P1-N001",
        kind: "work",
        title: `The root, revision ${revision}`,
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
      leaf("P1-N010", "Starts needing the owner", gatedFromRevision2),
      leaf("P1-N011", "Stops needing the owner", gatedUntilRevision2),
      leaf("P1-N012", "Starts running"),
      leaf("P1-N013", "Finishes"),
      leaf("P1-N014", "Already finished, a child of P1-N013", {
        parent: "P1-N013",
      }),
    ],
    tasks: [...ALWAYS_TASKS, ...(revision >= 2 ? REVISION_2_TASKS : [])],
    decisions: [],
  };
}

type TaskEntry = State["tasks"][number];

/** P1-N014's own closed task, present from revision 1 onward: it
 * already carries D222's quasi flag (questioned, since its status is
 * `needs-judgment`) before P1-N013, its parent, gets its own at
 * revision 2. */
const ALWAYS_TASKS: TaskEntry[] = [
  {
    id: "T902",
    node: "P1-N014",
    step: "execute",
    status: "needs-judgment",
    role: "implementer",
    model: "recorded-model",
    session: null,
    tokens: { in: null, out: null },
    opened: isoSeconds(BASE_TIME - 10 * 3_600_000),
    closed: isoSeconds(BASE_TIME - 2 * 3_600_000),
    base: null,
    ref: "def5678",
    pr: null,
    summary: "Needs a look.",
    notes: null,
  },
];

const REVISION_2_TASKS: TaskEntry[] = [
  {
    id: "T900",
    node: "P1-N012",
    step: "execute",
    status: "open",
    role: "implementer",
    model: null,
    session: null,
    tokens: { in: null, out: null },
    opened: isoSeconds(BASE_TIME),
    closed: null,
    base: null,
    ref: null,
    pr: null,
    summary: null,
    notes: null,
  },
  {
    id: "T901",
    node: "P1-N013",
    step: "execute",
    status: "closed",
    role: "implementer",
    model: "recorded-model",
    session: null,
    tokens: { in: null, out: null },
    opened: isoSeconds(BASE_TIME - 3_600_000),
    closed: isoSeconds(BASE_TIME),
    base: null,
    ref: "abc1234",
    pr: null,
    summary: "Finished.",
    notes: null,
  },
];

function stateJson(state: State): string {
  return JSON.stringify(state, null, 2) + "\n";
}

function commit(repo: InMemoryRepo, revision: number): string {
  const content = stateJson(stateAt(revision));
  const hash = createHash("sha1").update(`rev-${revision}`).digest("hex");
  repo.setFile(hash, "orchestration/state.json", content);
  repo.heads.set("main", hash);
  return hash;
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
interface PageResponse {
  url(): string;
  text(): Promise<string>;
}
interface Page {
  goto(url: string): Promise<{ status(): number } | null>;
  click(selector: string): Promise<void>;
  close(): Promise<void>;
  isDisabled(selector: string): Promise<boolean>;
  /** A real function, run in the page over CDP: a *string* here would
   * be parsed by the page's own `eval`, which the strict CSP this
   * node adds (`script-src 'self'`, no `'unsafe-eval'`) refuses. */
  evaluate<T, A = undefined>(fn: (arg: A) => T, arg?: A): Promise<T>;
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
  waitForResponse(
    predicate: (response: PageResponse) => boolean,
    options?: { timeout?: number },
  ): Promise<PageResponse>;
}

interface AmbientElement {
  hasAttribute(name: string): boolean;
  getAttribute(name: string): string | null;
  textContent: string | null;
  tagName: string;
  firstElementChild: AmbientElement | null;
  querySelector(selector: string): AmbientElement | null;
}
/** Ambient, browser-side only: every `page.evaluate`/`waitForFunction`
 * callback below runs inside the page over CDP, never in this
 * process, but this file is checked against Node's lib (no DOM), so
 * `document` is declared loosely here rather than by adding the DOM
 * lib to the whole project for one script (the same reason the other
 * preview checks declare their own). */
declare const document: {
  querySelector(selector: string): AmbientElement | null;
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

const WATCHED_IDS = [
  "P1-N001",
  "P1-N010",
  "P1-N011",
  "P1-N012",
  "P1-N013",
  "P1-N014",
];

interface RowMarks {
  attention: boolean;
  belowOwner: string | null;
  belowFlight: string | null;
  belowReady: string | null;
  belowQuasi: string | null;
  ownQuasi: string | null;
  ownQuasiStrong: boolean;
}

/** Every watched row's attention mark and counts, the way criterion 1
 * compares a patched page against a fresh load of the same commit. */
async function marks(page: Page): Promise<Record<string, RowMarks | null>> {
  return page.evaluate((ids: string[]) => {
    const out: Record<string, RowMarks | null> = {};
    for (const id of ids) {
      const li = document.querySelector('li[data-node="' + id + '"]');
      if (!li) {
        out[id] = null;
        continue;
      }
      // The row's own content only: its `<div class="leaf">`, or its
      // `<summary>` — the same boundary ../appScript.ts's
      // `ownRowBody` draws, so a nested row's own flags are never
      // read as this row's (a plain `li.querySelector` would find a
      // descendant's when this row carries none of its own).
      const first = li.firstElementChild;
      const body = first
        ? first.tagName === "DETAILS"
          ? first.firstElementChild
          : first
        : null;
      const owner = body && body.querySelector("[data-below-owner]");
      const flight = body && body.querySelector("[data-below-flight]");
      const ready = body && body.querySelector("[data-below-ready]");
      const belowQuasi = body && body.querySelector("[data-below-quasi]");
      const ownQuasi = body && body.querySelector("[data-quasi]");
      out[id] = {
        attention: li.hasAttribute("data-attention"),
        belowOwner:
          owner && owner.textContent !== null ? owner.textContent.trim() : null,
        belowFlight:
          flight && flight.textContent !== null
            ? flight.textContent.trim()
            : null,
        belowReady:
          ready && ready.textContent !== null ? ready.textContent.trim() : null,
        belowQuasi:
          belowQuasi && belowQuasi.textContent !== null
            ? belowQuasi.textContent.trim()
            : null,
        ownQuasi:
          ownQuasi && ownQuasi.textContent !== null
            ? ownQuasi.textContent.trim()
            : null,
        ownQuasiStrong: ownQuasi
          ? ownQuasi.hasAttribute("data-quasi-strong")
          : false,
      };
    }
    return out;
  }, WATCHED_IDS);
}

function sameMarks(
  a: Record<string, RowMarks | null>,
  b: Record<string, RowMarks | null>,
): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = "majodali/project-orchestrator";
  delete process.env.MCP_AUTH_TOKEN;

  const repo = new InMemoryRepo();
  commit(repo, 1);
  let clockMs = BASE_TIME;

  const app = createApp({
    view: { reader: repo, now: () => new Date(clockMs) },
  });
  const port = await freePort();
  const server = serve({ fetch: app.fetch, port });
  const base = `http://127.0.0.1:${port}`;

  const require = createRequire(import.meta.url);
  const { chromium } = require("playwright") as { chromium: Chromium };
  const browser = await chromium.launch();
  try {
    // Past every `clockMs` this check moves to (the quasi-lapse step
    // moves it 25 hours past `BASE_TIME`), but within the cookie's own
    // 30-day maximum age: the server checks its expiry against its
    // own mocked clock, not real time.
    const cookieValue = signViewCookie(
      VIEW_TOKEN,
      Math.floor(BASE_TIME / 1000) + 48 * 3600,
    );
    const context = await browser.newContext({
      viewport: { width: 1200, height: 800 },
    });
    await context.addCookies([
      { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
    ]);

    // The open tab: stays on the first commit until each background
    // patch below.
    const page = await context.newPage();
    await page.goto(`${base}/view/majodali/project-orchestrator?open=all`);
    await page.waitForFunction(
      () => !!document.querySelector('li[data-node="P1-N013"]'),
      undefined,
      { timeout: 5_000 },
    );

    // 1, 2 and 4: the commit with all four transitions.
    const responsePromise = page.waitForResponse(
      (res) =>
        /\/majodali\/project-orchestrator(\/api\/tree)?$/.test(res.url()),
      { timeout: 8_000 },
    );
    commit(repo, 2);
    const response = await responsePromise;
    check(
      "the update with no node added or removed fetches the skeleton, not the whole page (criterion 4)",
      /\/api\/tree$/.test(response.url()),
      response.url(),
    );
    // Criterion 4's own bytes-fetched record: this node (P5-N037)
    // changes only ../appScript.ts, the client script that reads the
    // skeleton — it adds no field to ../treeSkeleton.ts, so one
    // update's own bytes are unaffected by this node's work and are
    // the same before and after it (recorded in the pull request).
    const updateBytes = Buffer.byteLength(await response.text(), "utf8");
    console.log(`one background update fetched ${updateBytes} bytes`);

    await page.waitForFunction(
      () => {
        const row = document.querySelector('li[data-node="P1-N010"]');
        return !!row && row.hasAttribute("data-attention");
      },
      undefined,
      { timeout: 5_000 },
    );

    const patched = await marks(page);

    const freshPage = await context.newPage();
    await freshPage.goto(`${base}/view/majodali/project-orchestrator?open=all`);
    await freshPage.waitForFunction(
      () => !!document.querySelector('li[data-node="P1-N013"]'),
      undefined,
      { timeout: 5_000 },
    );
    const fresh = await marks(freshPage);
    await freshPage.close();

    check(
      "a background patch leaves every watched row's attention mark and below-counts equal to a fresh load of the same commit (criterion 1)",
      sameMarks(patched, fresh),
      JSON.stringify({ patched, fresh }),
    );
    check(
      "the newly-gated child carries data-attention, the newly-quiet one does not",
      patched["P1-N010"]?.attention === true &&
        patched["P1-N011"]?.attention === false,
    );
    check(
      "the root's below-owner, below-flight and below-ready flags are all present, from the three live transitions",
      patched["P1-N001"]?.belowOwner !== null &&
        patched["P1-N001"]?.belowFlight !== null &&
        patched["P1-N001"]?.belowReady !== null,
      JSON.stringify(patched["P1-N001"]),
    );
    check(
      "the finished child carries D222's own quasi flag, patched with no reload (criterion 3, appearing)",
      patched["P1-N013"]?.ownQuasi === "recently finished" &&
        patched["P1-N001"]?.belowQuasi !== null,
    );
    check(
      "P1-N013's own quasi flag appears beside its already-quasi child P1-N014's, each keeping its own strength (criterion 3, nested)",
      patched["P1-N013"]?.ownQuasi === "recently finished" &&
        patched["P1-N013"]?.ownQuasiStrong === false &&
        patched["P1-N014"]?.ownQuasi === "needs a look" &&
        patched["P1-N014"]?.ownQuasiStrong === true,
      JSON.stringify({ p13: patched["P1-N013"], p14: patched["P1-N014"] }),
    );

    // 2: the control reads the patched mark, not a stale one.
    check(
      "the control is enabled now P1-N010 needs the owner",
      !(await page.isDisabled("[data-next-attention]")),
    );
    await page.click("[data-next-attention]");
    await page.waitForFunction(
      () => {
        const panel = document.querySelector("[data-node-panel]");
        return !!panel && panel.getAttribute("data-selected") === "P1-N010";
      },
      undefined,
      { timeout: 5_000 },
    );
    check(
      "the next-attention control reaches the child that newly needs the owner, from the patched mark (criterion 2)",
      true,
    );

    // 3: the quasi window lapses, with a further commit and no reload.
    clockMs = BASE_TIME + 25 * 3_600_000; // past QUASI_STATUS_HOURS (24h)
    const lapsePromise = page.waitForResponse(
      (res) => /\/api\/tree$/.test(res.url()),
      { timeout: 8_000 },
    );
    commit(repo, 3); // unchanged but for the root's title: a fresh SHA
    await lapsePromise;
    await page.waitForFunction(
      () => {
        const row = document.querySelector('li[data-node="P1-N013"]');
        return !!row && !row.querySelector("[data-quasi]");
      },
      undefined,
      { timeout: 5_000 },
    );

    const lapsed = await marks(page);
    const freshLapsed = await context.newPage();
    await freshLapsed.goto(
      `${base}/view/majodali/project-orchestrator?open=all`,
    );
    await freshLapsed.waitForFunction(
      () => !!document.querySelector('li[data-node="P1-N013"]'),
      undefined,
      { timeout: 5_000 },
    );
    const freshLapsedMarks = await marks(freshLapsed);
    await freshLapsed.close();

    check(
      "the quasi flag lapses once its window passes, with no reload, equal to a fresh load (criterion 3, lapsing)",
      lapsed["P1-N013"]?.ownQuasi === null &&
        sameMarks(lapsed, freshLapsedMarks),
      JSON.stringify({ lapsed, freshLapsedMarks }),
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
