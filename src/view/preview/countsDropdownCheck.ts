/**
 * A hand-run check of band 1's status chips' own dropdowns (node
 * P5-N090) — the same pattern `searchCheck.ts` and `gutterMarkCheck.ts`
 * use, and for the same reason: opening a list, closing it again and
 * moving the tree's own selection are DOM behaviour `appScript.ts`
 * runs in a browser, which `npm test`'s fakes never execute.
 *
 *   npx tsx src/view/preview/countsDropdownCheck.ts
 *
 * It serves a fixture with one gated, two blocked, one in-flight and
 * one actionable leaf, each nested two levels under its own root (the
 * roots and their middle nodes all `broken-down`, so none of them is
 * itself counted by a chip), and checks, in one browser session:
 *
 *   1. a press of each of the four chips opens a list under it, naming
 *      every node it counts by id and title, the list's length equal
 *      to the chip's own count — the blocked chip's two, so the list
 *      is checked against more than a single item;
 *   2. with the blocked list open, nested two levels under two
 *      `broken-down` ancestors that start folded (neither needs the
 *      owner, so neither opens by the server's own default), choosing
 *      one closes the list, shows that node in the node panel and
 *      brings its row into sight, unfolding both its ancestors'
 *      `<details>`.
 *
 * A third check, past the two criteria this node asks a browser check
 * for: a press outside every open list closes it too (criterion 4),
 * since the same click handler decides both and the one case is cheap
 * once the other is already open.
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

const VIEW_TOKEN = "preview-counts-dropdown-check-token";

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

/** One node, otherwise plain: a root unless `parent` names one. */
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

/** Four branches, each a root and a middle node both `broken-down` (so
 * neither is itself counted by any chip) over one leaf of the class
 * its branch names — Bravo carries two, to check the list against a
 * count greater than one. Nothing here needs the owner except the one
 * gated leaf, so every other branch starts folded by the server's own
 * default (`isDefaultOpen`, ../treePage.ts). */
function fixtureState(): State {
  return {
    schema: 0,
    project: "majodali/project-orchestrator",
    nodes: [
      plainNode("P1-N010", "Alpha branch", { stage: "broken-down" }),
      plainNode("P1-N001", "Alpha gated leaf", {
        parent: "P1-N010",
        hold: { kind: "gated", reason: "owner review" },
      }),

      plainNode("P1-N020", "Bravo branch", { stage: "broken-down" }),
      plainNode("P1-N021", "Bravo inner one", {
        parent: "P1-N020",
        stage: "broken-down",
      }),
      plainNode("P1-N002", "Bravo blocked leaf one", {
        parent: "P1-N021",
        hold: { kind: "blocked", reason: "no credential" },
      }),
      plainNode("P1-N022", "Bravo inner two", {
        parent: "P1-N020",
        stage: "broken-down",
      }),
      plainNode("P1-N005", "Bravo blocked leaf two", {
        parent: "P1-N022",
        hold: { kind: "blocked", reason: "no credential" },
      }),

      plainNode("P1-N030", "Charlie branch", { stage: "broken-down" }),
      plainNode("P1-N003", "Charlie running leaf", {
        parent: "P1-N030",
        stage: "executing",
      }),

      plainNode("P1-N040", "Delta branch", { stage: "broken-down" }),
      plainNode("P1-N004", "Delta ready leaf", { parent: "P1-N040" }),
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
  click(selector: string): Promise<void>;
  isVisible(selector: string): Promise<boolean>;
  evaluate<T, A = undefined>(fn: (arg: A) => T, arg?: A): Promise<T>;
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
}

interface AmbientElement {
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  tagName: string;
  textContent: string;
  open?: boolean;
  parentElement: AmbientElement | null;
  querySelectorAll(selector: string): AmbientElement[];
}
declare const document: {
  querySelector(selector: string): AmbientElement | null;
  body: AmbientElement;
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

async function listItemCount(page: Page, status: string): Promise<number> {
  return page.evaluate((s: string) => {
    const list = document.querySelector(`[data-chip-list="${s}"]`);
    return list ? list.querySelectorAll("li").length : -1;
  }, status);
}

async function listNamesEvery(
  page: Page,
  status: string,
  ids: readonly string[],
): Promise<boolean> {
  return page.evaluate(
    (arg: { status: string; ids: string[] }) => {
      const list = document.querySelector(`[data-chip-list="${arg.status}"]`);
      if (!list) return false;
      const text = list.textContent;
      return arg.ids.every((id) => text.includes(id));
    },
    { status, ids: [...ids] },
  );
}

async function chipCount(page: Page, attr: string): Promise<string | null> {
  return page.evaluate(
    (a: string) => document.querySelector(`[${a}]`)?.getAttribute(a) ?? null,
    attr,
  );
}

async function isListHidden(page: Page, status: string): Promise<boolean> {
  return page.evaluate((s: string) => {
    const list = document.querySelector(`[data-chip-list="${s}"]`);
    return !list || list.hasAttribute("hidden");
  }, status);
}

async function ancestorDetailsOpen(
  page: Page,
  nodeId: string,
): Promise<boolean> {
  return page.evaluate((id: string) => {
    const el = document.querySelector(`li[data-node="${id}"]`);
    let p = el ? el.parentElement : null;
    while (p) {
      if (p.tagName === "DETAILS" && !p.open) return false;
      p = p.parentElement;
    }
    return true;
  }, nodeId);
}

async function selectedId(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const panel = document.querySelector("[data-node-panel]");
    return panel ? panel.getAttribute("data-selected") : null;
  });
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = "majodali/project-orchestrator";
  delete process.env.MCP_AUTH_TOKEN;

  const repo = new InMemoryRepo();
  const sha = createHash("sha1").update("counts-dropdown-check").digest("hex");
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
    await page.goto(`${base}/view/majodali/project-orchestrator`);
    await page.waitForFunction(
      () => !!document.querySelector('li[data-node="P1-N004"]'),
      undefined,
      { timeout: 5_000 },
    );

    // Baseline: nothing but the gated leaf's own path opens by the
    // server's default fold (owner mode); the blocked branch, two
    // levels of it, starts closed.
    check(
      "before any click, the blocked leaf's row is not yet reachable",
      !(await ancestorDetailsOpen(page, "P1-N002")),
    );

    // 1. Each chip's press opens a list naming every node it counts,
    // the list's own length equal to the count.
    const chips: Array<{
      status: string;
      attr: string;
      ids: string[];
    }> = [
      { status: "owner", attr: "data-count-owner", ids: ["P1-N001"] },
      {
        status: "blocked",
        attr: "data-count-blocked",
        ids: ["P1-N002", "P1-N005"],
      },
      { status: "flight", attr: "data-count-flight", ids: ["P1-N003"] },
      { status: "ready", attr: "data-count-ready", ids: ["P1-N004"] },
    ];
    for (const c of chips) {
      await page.click(`[data-chip="${c.status}"]`);
      const declaredCount = await chipCount(page, c.attr);
      check(
        `the "${c.status}" chip's list is open after a press`,
        !(await isListHidden(page, c.status)),
      );
      check(
        `the "${c.status}" list's length equals its own count (${declaredCount})`,
        (await listItemCount(page, c.status)) === Number(declaredCount),
        `expected ${c.ids.length}, the chip read ${declaredCount}`,
      );
      check(
        `the "${c.status}" list names every node it counts, by id`,
        await listNamesEvery(page, c.status, c.ids),
      );
      // A second press of the same chip closes it, leaving a clean
      // state for the next one in this loop.
      await page.click(`[data-chip="${c.status}"]`);
      check(
        `a second press of the "${c.status}" chip closes its own list`,
        await isListHidden(page, c.status),
      );
    }

    // 2. Choosing a node from the blocked list (two levels nested,
    // both ancestors folded by default) closes the list, selects the
    // node and unfolds its whole path.
    await page.click('[data-chip="blocked"]');
    check(
      "the blocked list is open before choosing from it",
      !(await isListHidden(page, "blocked")),
    );
    await page.click('[data-chip-list="blocked"] [data-chip-select="P1-N002"]');
    await page.waitForFunction(
      () => {
        const panel = document.querySelector("[data-node-panel]");
        return !!panel && panel.getAttribute("data-selected") === "P1-N002";
      },
      undefined,
      { timeout: 5_000 },
    );
    check(
      "choosing a node from the list closes that list",
      await isListHidden(page, "blocked"),
    );
    check(
      "choosing it shows that node in the node panel",
      (await selectedId(page)) === "P1-N002",
    );
    check(
      "choosing it unfolds both its ancestors' <details>",
      await ancestorDetailsOpen(page, "P1-N002"),
    );
    check(
      "the row is visible once chosen",
      await page.isVisible('li[data-node="P1-N002"]'),
    );

    // 3. Past the two criteria above: a press outside every open list
    // closes it (criterion 4), the same click handler's other branch.
    await page.click('[data-chip="ready"]');
    check(
      "the ready list is open before a press elsewhere",
      !(await isListHidden(page, "ready")),
    );
    await page.click("body");
    check(
      "a press outside the open list closes it",
      await isListHidden(page, "ready"),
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
