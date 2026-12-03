/**
 * A hand-run check of the gutter mark (node P5-N064, C2, "The status
 * vocabulary") — the same pattern `landingRowCheck.ts` uses, and for
 * the same reason: a computed CSS colour is not something vitest's
 * fakes render.
 *
 *   npx tsx src/view/preview/gutterMarkCheck.ts
 *
 * It serves a hand-built fixture carrying all nine `NodeClass`
 * values (one node each, `P1-N001` through `P1-N009`) and checks, in
 * one browser session:
 *
 *   1. the six marks the nine map to (`needs you`, `blocked`,
 *      `running`, `ready`, `waiting`, `done`) each carry a distinct
 *      computed colour and a distinct glyph — six of each, asserted
 *      by set size;
 *   2. each of those six rows' accessible name (its `aria-label`)
 *      equals its status label exactly;
 *   3. the nine `NodeClass` values map to the gutter as the
 *      specification's table gives them: `in-progress` and `parked`
 *      carry no `data-mark` at all, `paused` reads as `waiting`, and
 *      every other value reads as its own row in the table.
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

const VIEW_TOKEN = "preview-gutter-mark-check-token";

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

/** One node of a stated class, otherwise plain: a root unless
 * `parent` names one. */
function plainNode(
  id: string,
  title: string,
  overrides: Partial<State["nodes"][number]>,
): State["nodes"][number] {
  return {
    id,
    kind: "work",
    title,
    outcome: `${title} exists and works.`,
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
    ...overrides,
  };
}

/** All nine `NodeClass` values, one node each, for the mapping
 * criterion 3: `P1-N007` (paused) is a child of `P1-N001` (gated), an
 * ancestor whose hold pauses it, so no tenth node is needed. */
function fixtureState(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      plainNode("P1-N001", "Gated, needing the owner", {
        stage: "planned",
        hold: { kind: "gated", reason: "owner review" },
      }),
      plainNode("P1-N002", "Blocked", {
        stage: "specified",
        hold: { kind: "blocked", reason: "no credential" },
      }),
      plainNode("P1-N003", "In flight", { stage: "executing" }),
      plainNode("P1-N004", "In progress, its children carry the work", {
        stage: "broken-down",
      }),
      plainNode("P1-N005", "Waiting on a dependency", {
        after: ["P1-N004"],
      }),
      plainNode("P1-N006", "Ready, starts automatically", {}),
      plainNode("P1-N007", "Paused by a held ancestor", {
        parent: "P1-N001",
      }),
      plainNode("P1-N008", "Done", {
        stage: "done",
        done: "2026-12-01",
      }),
      plainNode("P1-N009", "Parked", { stage: "parked" }),
    ],
    tasks: [
      {
        id: "T900",
        node: "P1-N003",
        step: "execute",
        status: "open",
        role: "implementer",
        model: null,
        session: null,
        tokens: { in: null, out: null },
        opened: "2026-12-01T00:00:00Z",
        closed: null,
        base: null,
        ref: null,
        pr: null,
        summary: null,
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
  evaluate<T, A = undefined>(fn: (arg: A) => T, arg?: A): Promise<T>;
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
}

declare const document: {
  querySelector(selector: string): {
    getAttribute(name: string): string | null;
    textContent: string | null;
  } | null;
};
declare const window: {
  getComputedStyle(el: unknown): { color: string };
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

/** The mark element inside a node's own row, or null when the row
 * carries none (`in-progress`, `parked`). */
async function markInfo(
  page: Page,
  nodeId: string,
): Promise<{
  mark: string;
  glyph: string;
  color: string;
  label: string;
} | null> {
  return page.evaluate((id: string) => {
    const li = document.querySelector('li[data-node="' + id + '"]');
    if (!li) return null;
    const el = (
      li as unknown as {
        querySelector(s: string): {
          getAttribute(name: string): string | null;
          textContent: string | null;
        } | null;
      }
    ).querySelector("[data-mark]");
    if (!el) return null;
    return {
      mark: el.getAttribute("data-mark") ?? "",
      glyph: (el.textContent ?? "").trim(),
      color: window.getComputedStyle(el).color,
      label: el.getAttribute("aria-label") ?? "",
    };
  }, nodeId);
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = "majodali/project-orchestrator";
  delete process.env.MCP_AUTH_TOKEN;

  const repo = new InMemoryRepo();
  const sha = createHash("sha1").update("gutter-mark-check").digest("hex");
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
      () => !!document.querySelector('li[data-node="P1-N009"]'),
      undefined,
      { timeout: 5_000 },
    );

    // Criterion 3: the nine NodeClass values map to the gutter as the
    // specification's table gives them.
    const expected: Record<string, string | null> = {
      "P1-N001": "needs you", // gated
      "P1-N002": "blocked",
      "P1-N003": "running", // in-flight
      "P1-N004": null, // in-progress: its children's bar carries it
      "P1-N005": "waiting",
      "P1-N006": "ready", // actionable
      "P1-N007": "waiting", // paused, by its ancestor P1-N001's hold
      "P1-N008": "done",
      "P1-N009": null, // parked: not rendered until the parked filter is on
    };
    const found: Record<string, string | null> = {};
    for (const id of Object.keys(expected)) {
      const info = await markInfo(page, id);
      found[id] = info?.mark ?? null;
    }
    check(
      "the nine NodeClass values map to the gutter's six marks (in-progress and parked carry none, paused reads as waiting)",
      JSON.stringify(found) === JSON.stringify(expected),
      JSON.stringify(found),
    );

    // Criteria 1 and 2: one row of each of the six marks.
    const sixRowIds = [
      "P1-N001",
      "P1-N002",
      "P1-N003",
      "P1-N005",
      "P1-N006",
      "P1-N008",
    ];
    const six = await Promise.all(sixRowIds.map((id) => markInfo(page, id)));
    const colors = new Set(six.map((m) => m?.color));
    const glyphs = new Set(six.map((m) => m?.glyph));
    check(
      "each of the six marks carries a distinct computed colour",
      colors.size === 6,
      JSON.stringify([...colors]),
    );
    check(
      "each of the six marks carries a distinct glyph",
      glyphs.size === 6,
      JSON.stringify([...glyphs]),
    );
    check(
      "every gutter mark's accessible name equals its own status label",
      six.every((m) => m !== null && m.label === m.mark),
      JSON.stringify(six.map((m) => [m?.mark, m?.label])),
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
