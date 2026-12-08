/**
 * A hand-run check of the node panel's reordering (node P5-N069, C7 of
 * P5-N050's specification), against a real browser — the same pattern
 * `pullRequestCheckStateCheck.ts` and `showcaseCheck.ts` use: the
 * panel is background-fetched and injected on a click
 * (`appScript.ts`), which `npm test`'s fakes never run, and whether a
 * `<details>` is rendered open or closed is browser behaviour, not
 * something a raw HTML string proves.
 *
 *   npx tsx src/view/preview/panelLeadsCheck.ts
 *
 * Serves one node carrying a closed task with a pull request (one
 * failing check) and a showcase entry, and a done check child whose
 * verify task found every criterion met, then in one browser session,
 * after selecting the node and waiting for its panel:
 *
 *   1. the six sections appear in the specification's order — needs,
 *      criteria, showcase, tasks, dependencies, note — each a plain,
 *      always-open section for the first two and a `<details>` for
 *      the rest (criterion 1);
 *   2. every one of those four `<details>` elements' `.open` is
 *      `false`: folded shut, not just missing the `open` attribute in
 *      markup (criterion 1);
 *   3. the outcome-and-criteria section itself carries the node's
 *      pull-request check state and, since no field records a met
 *      count yet, the check child's one verify judgement (criterion
 *      2, P5-N036).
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
import type { ShowcaseFileReader } from "../../planRegister/showcaseFiles.js";
import { ShowcaseFileNotFoundError } from "../../planRegister/showcaseFiles.js";
import { signViewCookie, VIEW_COOKIE_NAME } from "../viewAuth.js";

const VIEW_TOKEN = "preview-panel-leads-check-token";
const OWNER = "majodali";
const REPO = "project-orchestrator";
const FILE_OWNER = "majodali";
const FILE_REPO = "project-orchestrator-service";
const PR = `${FILE_OWNER}/${FILE_REPO}#69`;
const HEAD_SHA = "f".repeat(40);
const PICTURE_PATH = "docs/plans/p5-n050/panel.png";

/** The same shape as `test/support/view.ts`'s `FakeRepository`, kept
 * apart from `test/` so this script does not import test-only code
 * into the preview path (every other hand-run check's own copy, for
 * the same reason). */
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

/** One pull request, with one failing check, the same shape
 * `pullRequestCheckStateCheck.ts`'s own fixed reader answers. */
class FixedPullRequestDetails implements PullRequestDetails {
  async describe(refs: readonly string[]): Promise<PullRequestDetailsAnswer> {
    return {
      readable: refs.map((ref) => ({
        ref,
        repository: `${FILE_OWNER}/${FILE_REPO}`,
        number: 69,
        title: "The panel reordered",
        description: "",
        headSha: HEAD_SHA,
        open: true,
        merged: false,
        mergeable: false,
        mergeableState: "unstable",
        mergeCommitSha: null,
        checks: [{ name: "lint", conclusion: "failure" }],
      })),
      unreadable: [],
    };
  }
}

class InMemoryShowcaseFiles implements ShowcaseFileReader {
  readonly files = new Map<string, Buffer>();

  private key(owner: string, repo: string, sha: string, path: string): string {
    return `${owner}/${repo}@${sha}:${path}`;
  }

  set(
    owner: string,
    repo: string,
    sha: string,
    path: string,
    content: Buffer,
  ): void {
    this.files.set(this.key(owner, repo, sha, path), content);
  }

  async statFile(owner: string, repo: string, sha: string, path: string) {
    const buf = this.files.get(this.key(owner, repo, sha, path));
    if (!buf) throw new ShowcaseFileNotFoundError(owner, repo, path, sha);
    return { size: buf.length };
  }

  async readFile(
    owner: string,
    repo: string,
    sha: string,
    path: string,
    maxBytes: number,
  ): Promise<Buffer> {
    const stat = await this.statFile(owner, repo, sha, path);
    if (stat.size > maxBytes) throw new Error(`${path} is over the bound`);
    return this.files.get(this.key(owner, repo, sha, path))!;
  }
}

function stateAt(): State {
  return {
    schema: 0,
    project: `${OWNER}/${REPO}`,
    nodes: [
      {
        id: "P9-N069",
        kind: "work",
        title: "The node this check opens the panel on",
        outcome: "It exists and works.",
        stage: "done",
        parent: null,
        repository: `${FILE_OWNER}/${FILE_REPO}`,
        after: [],
        hold: null,
        start: "auto",
        nextStep: "execute",
        docs: { plan: null, spec: null },
        done: "2026-12-03",
        note: "A short note, so the note section renders (folded shut).",
      },
      {
        id: "P9-N070",
        kind: "check",
        title: "Verification of the node above",
        outcome: null,
        stage: "done",
        parent: "P9-N069",
        repository: `${FILE_OWNER}/${FILE_REPO}`,
        after: [],
        hold: null,
        start: "auto",
        nextStep: "execute",
        docs: { plan: null, spec: null },
        done: "2026-12-03",
        note: null,
      },
    ],
    tasks: [
      {
        id: "T900",
        node: "P9-N069",
        step: "execute",
        status: "closed",
        role: "implementer",
        model: null,
        session: null,
        tokens: { in: null, out: null },
        opened: "2026-12-03T00:00:00Z",
        closed: "2026-12-03T01:00:00Z",
        base: null,
        ref: HEAD_SHA,
        pr: PR,
        summary: "Built it.",
        notes: null,
        showcase: [{ title: "Panel", path: PICTURE_PATH }],
      },
      {
        id: "T901",
        node: "P9-N070",
        step: "verify",
        status: "closed",
        role: "reviewer",
        model: null,
        session: null,
        tokens: { in: null, out: null },
        opened: "2026-12-03T01:00:00Z",
        closed: "2026-12-03T02:00:00Z",
        base: null,
        ref: null,
        pr: null,
        summary: "Every criterion was met.",
        notes: null,
      },
    ],
    decisions: [],
  };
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
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
  evaluate<T, A = undefined>(
    fn: (arg: A) => T | Promise<T>,
    arg?: A,
  ): Promise<T>;
}

/** One panel element, as much of it as the checks below read: its tag
 * name (`SECTION` or `DETAILS`), whether a `<details>` is open, and
 * its serialised markup. Ambient, browser-side only (the other
 * hand-run checks' own choice, e.g. `pullRequestCheckStateCheck.ts`):
 * this file is checked against Node's lib, which has no DOM. */
interface AmbientPanelElement {
  tagName: string;
  open: boolean;
  outerHTML: string;
}
declare const document: {
  querySelector(selector: string): AmbientPanelElement | null;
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
  process.env.MCP_PROJECT = `${OWNER}/${REPO}`;
  delete process.env.MCP_PROJECTS;
  delete process.env.MCP_AUTH_TOKEN;

  const repo = new InMemoryRepo();
  const sha = createHash("sha1").update("panel-leads-check").digest("hex");
  repo.setFile(sha, "orchestration/state.json", JSON.stringify(stateAt()));
  repo.heads.set("main", sha);

  const showcaseFiles = new InMemoryShowcaseFiles();
  showcaseFiles.set(
    FILE_OWNER,
    FILE_REPO,
    HEAD_SHA,
    PICTURE_PATH,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  );

  const app = createApp({
    view: {
      reader: repo,
      pullRequestDetails: new FixedPullRequestDetails(),
      showcaseFiles,
    },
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
      viewport: { width: 1200, height: 900 },
    });
    await context.addCookies([
      { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
    ]);
    const page = await context.newPage();
    await page.goto(`${base}/view/${OWNER}/${REPO}`);
    await page.click('[data-select="P9-N069"]');
    await page.waitForFunction(
      () => !!document.querySelector('[data-node-panel-for="P9-N069"]'),
      undefined,
      { timeout: 5000 },
    );

    const MARKERS = [
      "data-panel-needs",
      "data-panel-criteria",
      "data-panel-showcase",
      "data-panel-tasks",
      "data-panel-deps",
      "data-panel-note",
    ];

    // 1. The six markers appear, in the specification's order: the
    // whole panel's markup, read once, names each marker exactly once
    // in this order.
    const panelHtml = await page.evaluate(() => {
      const panel = document.querySelector("[data-node-panel-content]");
      return panel ? panel.outerHTML : "";
    }, undefined);
    const markerPattern = new RegExp(MARKERS.join("|"), "g");
    const order = [...panelHtml.matchAll(markerPattern)].map((m) => m[0]);
    check(
      "the six sections appear in the specification's order (criterion 1)",
      JSON.stringify(order) === JSON.stringify(MARKERS),
      JSON.stringify(order),
    );

    // 2. Needs and criteria are plain, always-open sections; the rest
    // are `<details>`, each folded shut — not just missing `open` in
    // markup, but closed as the browser itself reports it.
    const elements = await page.evaluate(
      (markers) =>
        markers.map((m) => {
          const el = document.querySelector(`[${m}]`);
          return el ? { tagName: el.tagName, open: el.open } : null;
        }),
      MARKERS,
    );
    const [needs, criteria, showcase, tasks, deps, note] = elements;
    check(
      "what needs you and the outcome-and-criteria section are plain sections, always open",
      needs?.tagName === "SECTION" && criteria?.tagName === "SECTION",
      JSON.stringify([needs, criteria]),
    );
    const folded = [showcase, tasks, deps, note];
    check(
      "the showcase, tasks, dependencies and note sections are `<details>`, folded shut (criterion 1)",
      folded.every((el) => el?.tagName === "DETAILS" && el.open === false),
      JSON.stringify(folded),
    );

    // 3. The outcome-and-criteria section carries the pull-request
    // check state and the verify judgement.
    const criteriaHtml = await page.evaluate(() => {
      const el = document.querySelector("[data-panel-criteria]");
      return el ? el.outerHTML : "";
    }, undefined);
    check(
      "the outcome-and-criteria section names the pull request's check state (criterion 2, P5-N036)",
      criteriaHtml.includes("data-panel-pull-requests") &&
        criteriaHtml.includes("lint: failure"),
    );
    check(
      "and, with no met count recorded, the check child's one verify judgement (criterion 2)",
      criteriaHtml.includes('data-verify-status="passed"') &&
        criteriaHtml.includes("T901"),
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
