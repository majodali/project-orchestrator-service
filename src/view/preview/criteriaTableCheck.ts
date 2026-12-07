/**
 * A hand-run check of the criteria table (node P5-N091), against a
 * real browser: the panel is fetched in the background and injected
 * beside the tree (`appScript.ts`), which vitest's fakes never run,
 * the same reason `pullRequestCheckStateCheck.ts` and the other
 * panel checks under this directory are hand-run scripts too.
 *
 *   npx tsx src/view/preview/criteriaTableCheck.ts
 *
 * Serves three real nodes from the preview fixture at `f2c9d46`
 * (docs/specs/p5-n091-criteria-table.md, criterion 18), their notes
 * and documents unchanged from the live project: P2-N073 (Form A, 15
 * items), P2-N048 (Form B, 10 items), and P1-N001 (a document, no
 * list). Checks each node's panel shows the table with the right row
 * count, the first and last row's text, and that P1-N001's panel
 * shows its document line and no table.
 *
 * Exits non-zero naming the first check that failed; prints each
 * check's result otherwise.
 */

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

const VIEW_TOKEN = "preview-criteria-table-check-token";
const OWNER = "majodali";
const REPO = "project-orchestrator";

/** The same shape as `test/support/view.ts`'s `FakeRepository`, kept
 * apart from `test/` so this script does not import test-only code
 * into the preview path. Read-only: this check makes no write. */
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

/** P2-N073's note, unchanged from the live project at `f2c9d46`: the
 * node the plan and the specification both name for Form A, 15 items. */
const P2_N073_NOTE =
  "Child B of P2-N063, the plan's items 4 to 12 and the specification's child B (docs/specs/p2-n063-verify-before-deploy.md), amended by its findings F1 and F3 and by D157 (answered A) and D151 (answered with the preview-only-secrets amendment). Criteria here, not in that document (D123). Independent of child A. Its work is in majodali/project-orchestrator-service, where a merge deploys, so it starts on approval.\n\nNames, from the specification's \"The preview's names\": stack `project-orchestrator-service-preview`; role `project-orchestrator-service-preview-deploy`; GitHub Environment `preview`; workflow .github/workflows/preview.yml; fixture project `majodali/orchestrator-preview` (D150); secrets `project-orchestrator-service-preview/mcp-auth-token`, `project-orchestrator-service-preview/github-app-private-key` and `project-orchestrator-service-preview/view-token`.\n\nCriteria.\n1. .github/workflows/preview.yml, on `workflow_dispatch` with the pull request number, deploys that pull request's merge ref (`refs/pull/<n>/merge`) to the preview stack by invoking scripts/deploy.sh with `STACK_NAME` and the preview's own secret names, App ID and project list in the environment, and nothing else. No second `sam deploy` call exists in the repository, and the definition that runs is `main`'s.\n2. A head repository other than `majodali/project-orchestrator-service` is refused, naming that head repository, before any credential is configured, and nothing is deployed.\n3. The job runs in the `preview` GitHub Environment (D157), with `persist-credentials: false` on checkout, the role assumed after `npm ci`, and one `concurrency` group, because there is one preview stack.\n4. The run's own preflight prints the OIDC claim's `sub`, and it is the environment form, ending `:environment:preview`, which the production deploy role's trust policy does not accept. Recorded with that policy's text (RU-019).\n5. The preview deploy role's policy lives in the service repository beside docs/deploy-role-permissions.md, scoped to CloudFormation `stack/project-orchestrator-service-preview/*` and the SAM managed stack, Lambda and IAM names beginning `project-orchestrator-service-preview-`, and Secrets Manager only the three preview secrets; it carries that document's naming caveat.\n6. template.yaml resolves `AuthTokenSecretName`, `GithubAppPrivateKeySecretName` and `ViewTokenSecretName` with no default, and scripts/deploy.sh and `sam deploy` each refuse without them (D151 as answered), so no preview can fall back to a production value.\n7. The preview answers through its own API Gateway endpoint: `/health` returns 200, and `/mcp/<owner>/<repo>` answers `service_identity` at the pull request's head commit.\n8. The run publishes a version, points the preview's `preprod` at it, smoke-tests the preview Function URL, and promotes the preview's own `live` only when that passed.\n9. A second preview run onto the existing stack succeeds: deploy.sh's `$LATEST` refusal does not trigger, because the previous run left the preview's `live` at a numbered version.\n10. Production is untouched across a preview run: its `live` `FunctionVersion` and the commit `service_identity` answers at the production endpoint are the same before and after, both recorded.\n11. The preview serves only `majodali/orchestrator-preview` (D150), and majodali/project-orchestrator's orchestration/state.json gains no commit over a preview run that exercises a write tool, shown by that file's commits across the run.\n12. A dispatchable job tears the preview stack down, and the scheduled daily run redeploys the preview from `main` rather than deleting it (F3), because deleting the stack changes the HTTP API id the configuration names. After a teardown production still answers (recorded), the next run recreates the stack, and the runbook says a teardown changes the endpoint, so `PREVIEW_DEPLOYS` must be set again.\n13. docs/runbook.md has a preview section: the stable endpoint, how a preview is started, what it serves, how it is torn down, and O-prev-1 to O-prev-5.\n14. No secret value appears in the workflow, a run's log, a comment, the runbook or either repository's pull requests.\n15. `npm test`, `npm run lint`, `npm run format` and `sam validate --lint` pass; documentation moves in the same pull request as the work; no pull request changes one of the five files the service owns.\n\nCannot finish before the owner's setup actions. Criteria 1 to 6, 13 and 15 are provable from the files; criteria 7 to 12 and 14 need a real run, which needs these five, listed as the specification lists them and in that order. O-prev-4 needs the policy this node delivers, so the policy text comes first and the role is created against it.\n- O-prev-1, the second GitHub App (D151). A new App owned by `majodali`, repository permissions Contents: Read and write and Pull requests: Read and write, installed on `majodali/orchestrator-preview` and nothing else. Record its numeric App ID, which is not secret, and generate a private key. It never holds `Actions`.\n- O-prev-2, the fixture repository (D150): `majodali/orchestrator-preview`, with its own orchestration/state.json, and O-prev-1's App installed on it. A repository new to the project, which is the owner's (RU-016).\n- O-prev-3, the three preview secrets, in the production stack's region, under exactly the names above: a freshly minted bearer token, O-prev-1's PEM private key, and a freshly minted view token. No production value is reused, and none is pasted elsewhere.\n- O-prev-4, the preview deploy role, `project-orchestrator-service-preview-deploy`, with the policy this node delivers and the trust subject D157 settles. Record its ARN.\n- O-prev-5, the `preview` GitHub Environment on majodali/project-orchestrator-service, with these environment variables, none a secret value and none permitted to begin `GITHUB_`: `AWS_PREVIEW_DEPLOY_ROLE_ARN`, `PREVIEW_STACK_NAME`, `PREVIEW_AUTH_TOKEN_SECRET_NAME`, `PREVIEW_SERVICE_GITHUB_APP_ID`, `PREVIEW_SERVICE_GITHUB_APP_PRIVATE_KEY_SECRET_NAME`, `PREVIEW_VIEW_TOKEN_SECRET_NAME` and `PREVIEW_MCP_PROJECTS`.\n\nFor the rework after T266, recorded at the owner's instruction, 2026-11-27 (\"note them\"). Two faults the delegating session found in majodali/project-orchestrator-service#63:\n(a) A name used twice. #63 uses the repository variable `PREVIEW_DEPLOYS` as a true/false switch that holds the scheduled daily run (.github/workflows/preview.yml and the runbook's teardown paragraph). The specification and P2-N074's criterion 4 define `PREVIEW_DEPLOYS` as the service's own setting, the list of items `<owner>/<repo>|<workflow file>|<endpoint>`, and this node's criterion 12 uses it in that sense. The rework gives the switch another name and leaves `PREVIEW_DEPLOYS` to P2-N074.\n(b) The order of the merge and the first run. GitHub dispatches a workflow only from a file on the default branch, so preview.yml must be on `main` before any preview run, while criteria 7 to 12 and 14 need a run. So the owner merges #63 by hand first, as on P2-N055 (D154); the merge deploys production but changes only workflows and documents. The rework says this in the runbook's section and in its ask to the owner, and any fix found by the first runs goes in a second pull request on a new branch.\nAlso recorded: the owner created majodali/orchestrator-preview and the second GitHub App, majodali-orchestrator-preview (O-prev-1, O-prev-2), and the delegating session pushed the fixture's first state file and renderings to that repository at the owner's instruction (\"push the fixture\").";

/** P2-N048's note, unchanged from the live project at `f2c9d46`: the
 * node the plan and the specification both name for Form B, 10 items. */
const P2_N048_NOTE =
  "Slice 2 of P2-N046. Criteria: docs/plans/p2-n046-service-fired-sessions.md, Design 1 to 5 and criteria 1 to 6, and this note. Writes to majodali/project-orchestrator-service (standing, RU-016), where the owner merges and a merge deploys, so it starts on approval; a pin move in this repository follows. Waits for P2-N047: nothing is built until the trial's record stands.\n\nCriteria. (1) The service fires only after a write of its own commits, never on a timer or a poll. (2) It writes the journal's `fired` line before the HTTP call, naming the node, the step, the task and the session answered. (3) It does not fire for a node and step while the node has an open task, within checkAfterMinutes of a `fired` line for that pair, or when two such lines stand since the node's last close; the third case is reported to the owner. (4) The fire limits come from orchestration/orchestrator.json, are counted from the journal's last hour, stay under the documented caps of 30 an hour per task and 100 an hour per account, and a 429 stops firing for that task until Retry-After has passed. (5) At most two fires leave one write. (6) The call carries the documented headers, including anthropic-version, and the node, step and commit as `text`; nothing the session does depends on that text (D121). (7) The token is read at runtime from AWS Secrets Manager and cached briefly; no token is in git, in a log or in the function's configuration. (8) The whole path is behind one setting that is off until P2-N047's record stands, and the tests cover the ledger, the three no-fire rules, the limits and a 429. (9) No model inference runs in the service. (10) One pull request there; the owner merges it and that merge deploys; then this repository's project-orchestrator-service pin moves to the merged commit and npm run check stays green.\n\nRecorded at the owner's instruction, 2026-11-21 (\"record it on P2-N048\"). A session cannot judge from a node's note which repository an offered step belongs to. `task_next` answers every candidate for a role whatever repository the step's work is in, and the saved prompts told a session to take the first candidate whose work is in its own repository, by the note's prose. It went wrong both ways in the trial by hand: T216, the implementer in majodali/project-orchestrator, passed over P4-N057's pin move, which was first in line and was work in that repository, and took P2-N047; T219, the implementer in majodali/project-orchestrator-service, claimed P4-N073's second half, a pin move and a sentence in majodali/project-orchestrator, and had to close blocked (D129). A service fix is two steps in two repositories on one node (the pull request there, then the pin move here), and nothing in the state says which is left. For this node's work to settle: the service knows which repository each offered step belongs to, fires the scheduled task for that repository, and `task_next` answers a session only the steps of the repository it was fired for.\n\nRecorded at the owner's instruction, 2026-11-23 (\"Add a note for verification before deploy.\"). The fired route still needs the owner's hand where a service change's criteria can only be checked on the live deployment: the service merges a pull request when its verification passes, the verification cannot pass before the deploy, and the deploy needs the merge. On P2-N054 this took two merges by hand (majodali/project-orchestrator-service#55 and #56), and the first deployed a change whose project paths the gateway did not route; the local run that both the implementer and the reviewer tested has no gateway in front. The deploy path already has a pre-production copy (the preprod alias and its function URL, \"deploy, then promote\"). Not planned anywhere yet: a way for a reviewer to verify a service pull request against a pre-production deployment before it is merged and promoted, so that such a node needs no merge by hand. It has no node of its own; whether it becomes one is the owner's to say.\n\nAlso observed the same day: a session cannot fire the owner's scheduled tasks. The tool refused with \"Agents can only fire routines they created\". So until this node's fire exists, each fire is the owner's Run now.\n\nFor the rework after T250, recorded at the owner's instruction, 2026-11-24 (\"Note it on P2-N048 with your recommendations; terms ratified\"). The reviewer of T250 left two points for the owner and raised no decision, since a decision on a failed verification would gate the node and stop the rework. The owner settles them as the delegating session recommended:\n(a) A daily cap on fires is required. Design 4 of docs/plans/p2-n046-service-fired-sessions.md names three limits, per task, per account and a daily cap, \"so a fault cannot spend the subscription\"; criterion 4 above restates only the two hourly ones. The rework adds the daily cap, counted from the journal like the hourly ones, with a test.\n(b) The session a fire starts is recorded. The `fired` line is still written before the call, as criterion 2 requires; after a successful call a second journal line records the `claude_code_session_id` the endpoint answered, tied to the first, so the journal says which session a fire made. Today that identifier is discarded, which is the provenance gap D127 and P2-N047's record named.\nThe reviewer's three findings stand as T250's summary gives them and are the rework's main work: the view's own writes (a decision answered, a start approved, a hold lifted, a review accepted, in src/view/routes.ts) run the fire check as a session's tool writes do; a role and repository with no scheduled task configured is reported to the owner without opening a decision on the node, because an open decision gates the node for every session, and D122 configures only some pairs at first; and the daily cap of (a). Criterion 10, the owner's merge, the deploy and the pin move, cannot be met before a merge and waits: when the rest is verified the reviewer asks the owner for the merge, as on P2-N055 (D154), until P2-N063 exists.\nTerms ratified by the owner, 2026-11-24: \"fire check\", the pass that runs after one of the service's own writes and decides from the state, the settings and the journal what to fire and what to report; \"fire ledger\", the `fired` and `fire-429` lines the journal carries, which the fire check reads so it does not fire twice.\n\nCriterion 10 amended at the owner's instruction, 2026-11-25 (\"apply D163\"). D163, raised by T258 on P2-N067 and answered A by the owner: criterion 10 ends at the deploy. It now reads: one pull request in majodali/project-orchestrator-service; the owner merges it and that merge deploys. The move of this repository's project-orchestrator-service pin to the merged commit is P2-N049's work, because this node's repository is majodali/project-orchestrator-service and no task on it can be claimed from this repository. As it happened: the owner merged majodali/project-orchestrator-service#59 on 2026-11-25, the deploy succeeded, the live service answers commit 7022a99, and T259 closed the verification.";

function stateAt(): State {
  return {
    schema: 0,
    project: `${OWNER}/${REPO}`,
    nodes: [
      {
        id: "P2-N073",
        kind: "work",
        title: "Preview deployment of an unmerged pull request",
        outcome: "It exists and works.",
        stage: "specified",
        parent: null,
        repository: "majodali/project-orchestrator-service",
        after: [],
        hold: null,
        start: "auto",
        nextStep: "execute",
        docs: { plan: null, spec: null },
        done: null,
        note: P2_N073_NOTE,
      },
      {
        id: "P2-N048",
        kind: "work",
        title: "The fire in the service",
        outcome: "It exists and works.",
        stage: "specified",
        parent: null,
        repository: "majodali/project-orchestrator-service",
        after: [],
        hold: null,
        start: "auto",
        nextStep: "execute",
        docs: { plan: null, spec: null },
        done: null,
        note: P2_N048_NOTE,
      },
      {
        id: "P1-N001",
        kind: "work",
        title: "Orchestrator v1: process specification and plugin",
        outcome: "It exists and works.",
        stage: "specified",
        parent: null,
        repository: null,
        after: [],
        hold: null,
        start: "auto",
        nextStep: "execute",
        docs: { plan: "docs/plans/orchestrator-v1.md", spec: null },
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
  content(): Promise<string>;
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

async function selectAndRead(page: Page, nodeId: string): Promise<string> {
  await page.click(`[data-select="${nodeId}"]`);
  await page.waitForFunction(
    (id) => !!document.querySelector(`[data-node-panel-for="${id}"]`),
    nodeId,
    { timeout: 5000 },
  );
  return page.content();
}

async function main(): Promise<void> {
  process.env.VIEW_TOKEN = VIEW_TOKEN;
  process.env.MCP_PROJECT = `${OWNER}/${REPO}`;
  delete process.env.MCP_PROJECTS;
  delete process.env.MCP_AUTH_TOKEN;

  const repo = new InMemoryRepo();
  const sha = "a".repeat(40);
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
    const context = await browser.newContext({
      viewport: { width: 1200, height: 900 },
    });
    await context.addCookies([
      { name: VIEW_COOKIE_NAME, value: cookieValue, url: base },
    ]);
    const page = await context.newPage();
    await page.goto(`${base}/view/${OWNER}/${REPO}`);

    // P2-N073: Form A, 15 items (docs/specs/p5-n091-criteria-table.md,
    // criterion 18).
    {
      const html = await selectAndRead(page, "P2-N073");
      const rows = [...html.matchAll(/data-criterion="(\d+)"/g)].map(
        (m) => m[1],
      );
      check(
        "P2-N073 shows 15 rows, numbered 1 to 15",
        rows.length === 15 && rows.every((n, i) => n === String(i + 1)),
        rows.join(","),
      );
      check(
        "P2-N073's first row carries its text",
        html.includes("deploys that pull request's merge ref"),
      );
      check(
        "P2-N073's last row carries its text",
        html.includes(
          "documentation moves in the same pull request as the work",
        ),
      );
    }

    // P2-N048: Form B, 10 items.
    {
      const html = await selectAndRead(page, "P2-N048");
      const rows = [...html.matchAll(/data-criterion="(\d+)"/g)].map(
        (m) => m[1],
      );
      check(
        "P2-N048 shows 10 rows, numbered 1 to 10",
        rows.length === 10 && rows.every((n, i) => n === String(i + 1)),
        rows.join(","),
      );
      check(
        "P2-N048's first row carries its text",
        html.includes(
          "The service fires only after a write of its own commits",
        ),
      );
      check(
        "P2-N048's last row carries its text",
        html.includes("npm run check stays green"),
      );
    }

    // P1-N001: a document, no list (criterion 12).
    {
      const html = await selectAndRead(page, "P1-N001");
      check(
        "P1-N001 shows the document line and no table",
        html.includes("plan: docs/plans/orchestrator-v1.md") &&
          !html.includes("data-criteria-table"),
      );
      check(
        "P1-N001 carries the reason in the markup",
        html.includes('"no-criteria-line"'),
      );
    }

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
