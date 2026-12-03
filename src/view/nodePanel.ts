/**
 * The node panel, fetched beside the tree when a node is selected
 * (node P5-N017; the specification of P5-N003, "The node panel" and
 * "The path", X1). One fragment of HTML, not a page: `GET
 * /view/<owner>/<repo>/api/node/<id>` (./routes.ts) answers it, and
 * the view's script (./appScript.ts) injects it beside the tree in
 * place of a navigation.
 *
 * Sections in the order item 8 of P5-N001's note asks for, actionable
 * first and the note last, folded shut: (1) what the node needs from
 * the owner — its hold, its lifecycle actions, its open decisions;
 * (2) its outcome and criteria, with the one met-or-not judgement its
 * check child's last verify task carries (section "Which criteria are
 * met, today and later"); (3) its tasks; (4) its dependencies, each a
 * link that selects that node rather than navigating to it, which
 * also highlights them in the tree (item 7, X6: appScript.ts); (5)
 * its note.
 *
 * Kept apart from nodePage.ts and treePage.ts (./parts.ts: "the tree,
 * node and task pages import downward and never each other"): this
 * module imports only ./actions.ts, ./html.ts, ./parts.ts and the
 * model, and repeats their small row helpers rather than import a
 * sibling page module.
 */

import {
  attentionReason,
  childrenOf,
  classifyAll,
  nodesById,
  type NodeClass,
} from "../model/check.js";
import { originsOfDecisions } from "../model/decisionOrigins.js";
import type { Decision, Node, State, Task } from "../model/schema.js";
import { decisionForm, nodeActionForms } from "./actions.js";
import type { PageCommit } from "./html.js";
import { blobUrl, escapeHtml, richText } from "./html.js";
import {
  classBadge,
  nodeHref,
  pullRequestUrl,
  taskPagePath,
  type PullRequestPanelInfo,
} from "./parts.js";

function richSpan(value: string, extraClass = ""): string {
  return `<span class="pre${extraClass ? ` ${extraClass}` : ""}">${richText(value)}</span>`;
}

/** A link to another node that selects it in the panel, rather than
 * navigating away (item 7's plain form; highlighting is X6's). */
function nodeSelectLink(n: Node, cls: NodeClass): string {
  return `<li><button type="button" class="linklike" data-select="${escapeHtml(n.id)}">${classBadge(cls)} ${escapeHtml(n.title)} <span class="id">${escapeHtml(n.id)}</span></button></li>`;
}

function dependencyList(
  nodes: Node[],
  classes: Map<string, NodeClass>,
  empty: string,
): string {
  if (nodes.length === 0)
    return `<span class="note">${escapeHtml(empty)}</span>`;
  return `<ul class="plain">${nodes.map((n) => nodeSelectLink(n, classes.get(n.id)!)).join("")}</ul>`;
}

/** An open decision, with the form that closes it; a decision already
 * answered is not the owner's to act on, so it stays off the panel
 * (item 3: most decisions are answered in a session, and this is just
 * what is left for the view). */
function openDecisionRow(d: Decision, owner: string, repo: string): string {
  const dflt = d.default
    ? ` <span class="note">Default: ${richSpan(d.default)}</span>`
    : "";
  return `<li id="${escapeHtml(d.id)}" data-decision="${escapeHtml(d.id)}"><span class="id">${escapeHtml(d.id)}</span> ${richSpan(d.question)}${dflt}${decisionForm(d, owner, repo)}</li>`;
}

function needsSection(
  node: Node,
  state: State,
  classes: Map<string, NodeClass>,
  pullRequests: PullRequestPanelInfo[] | undefined,
  owner: string,
  repo: string,
): string {
  const hold = node.hold
    ? `<p class="hold pre" data-hold>${richText(node.hold.reason)}</p>`
    : classes.get(node.id) === "gated"
      ? `<p class="hold pre" data-hold>${richText(attentionReason(node))}</p>`
      : "";
  const actions = nodeActionForms(node, state, owner, repo, pullRequests);
  const open = state.decisions.filter(
    (d) => d.node === node.id && d.chosen === null,
  );
  const decisionsHtml =
    open.length > 0
      ? `<p class="note">Open decisions:</p><ul class="plain" data-panel-decisions>${open.map((d) => openDecisionRow(d, owner, repo)).join("")}</ul>`
      : "";
  const nothing = hold === "" && actions === "" && decisionsHtml === "";
  return [
    "<section data-panel-needs>",
    "<h2>What this needs from you</h2>",
    nothing ? '<p class="note" data-empty>Nothing needs you here.</p>' : "",
    hold,
    actions,
    decisionsHtml,
    "</section>",
  ].join("\n");
}

/** The whole node's one met-or-not judgement: its check child's last
 * verify task, `closed` meaning every criterion was met and `blocked`
 * meaning one was not (the unmet ones in that task's summary). */
interface VerifyJudgement {
  taskId: string;
  status: "closed" | "blocked" | "none";
  summary: string | null;
}

function verifyJudgementOf(
  node: Node,
  state: State,
  children: Map<string, Node[]>,
): VerifyJudgement | null {
  const check = (children.get(node.id) ?? []).find((c) => c.kind === "check");
  if (!check) return null;
  const tasks = state.tasks
    .filter((t) => t.node === check.id && t.step === "verify")
    .sort((a, b) => (a.opened ?? "").localeCompare(b.opened ?? ""));
  const latest = tasks[tasks.length - 1];
  if (!latest) return null;
  const status =
    latest.status === "closed" || latest.status === "blocked"
      ? latest.status
      : "none";
  return { taskId: latest.id, status, summary: latest.summary };
}

/** Section 2: the outcome, and the criteria as the text where they
 * live today — a linked document, or, lacking one, the note itself,
 * read but never parsed, as "Which criteria are met, today and
 * later" (P5-N003's specification) requires. */
function criteriaSection(
  node: Node,
  state: State,
  children: Map<string, Node[]>,
  commit: PageCommit,
): string {
  const source = node.docs.plan
    ? { label: "plan", path: node.docs.plan }
    : node.docs.spec
      ? { label: "spec", path: node.docs.spec }
      : null;
  const criteria = source
    ? `<p data-criteria-source="document"><a data-document="${escapeHtml(source.label)}" href="${escapeHtml(blobUrl(commit, commit.sha, source.path))}">${escapeHtml(source.label)}: ${escapeHtml(source.path)}</a></p>`
    : node.note
      ? `<p class="note" data-criteria-source="note">From the note, read as free text and never ticked:</p><p class="pre" data-criteria-text>${richText(node.note)}</p>`
      : `<p class="note" data-criteria-source="none">No criteria recorded.</p>`;
  const judgement = verifyJudgementOf(node, state, children);
  const judgementHtml =
    judgement === null
      ? `<p class="note" data-verify-judgement="none">Not yet verified.</p>`
      : judgement.status === "closed"
        ? `<p data-verify-judgement="met">Verified: every criterion was met (<a href="${escapeHtml(taskPagePath(commit.owner, commit.repo, judgement.taskId))}">${escapeHtml(judgement.taskId)}</a>).</p>`
        : judgement.status === "blocked"
          ? `<p class="error" data-verify-judgement="unmet">Verified: one or more criteria were not met (<a href="${escapeHtml(taskPagePath(commit.owner, commit.repo, judgement.taskId))}">${escapeHtml(judgement.taskId)}</a>).</p><p class="pre" data-verify-summary>${richText(judgement.summary ?? "")}</p>`
          : `<p class="note" data-verify-judgement="none">Verification is in progress.</p>`;
  return [
    "<section data-panel-criteria>",
    "<h2>Outcome and criteria</h2>",
    node.outcome
      ? `<p class="outcome" data-outcome>${escapeHtml(node.outcome)}</p>`
      : '<p class="note" data-outcome>No outcome sentence recorded yet.</p>',
    criteria,
    judgementHtml,
    "</section>",
  ].join("\n");
}

function taskRow(t: Task, owner: string, repo: string): string {
  const pr = t.pr ? pullRequestUrl(t.pr) : null;
  const prCell = t.pr
    ? pr
      ? `<a href="${escapeHtml(pr)}">${escapeHtml(t.pr)}</a>`
      : escapeHtml(t.pr)
    : "";
  return [
    `<tr data-task="${escapeHtml(t.id)}">`,
    `<td><a href="${escapeHtml(taskPagePath(owner, repo, t.id))}">${escapeHtml(t.id)}</a></td>`,
    `<td>${escapeHtml(t.step)}</td>`,
    `<td>${escapeHtml(t.status)}</td>`,
    `<td>${escapeHtml(t.model ?? "")}</td>`,
    `<td>${prCell}</td>`,
    `<td class="pre">${richText(t.summary ?? "")}</td>`,
    "</tr>",
  ].join("");
}

/** One execute task on a node together with the verify task on its
 * check child that judged it, in order of opening (P5-N057, criterion
 * 1): only an execute task that itself closed `closed` ever gets a
 * verify task, so pairing skips a verify slot for one that closed
 * otherwise (gated on the owner) or is still open. */
interface Iteration {
  number: number;
  execute: Task;
  verify: Task | null;
}

function byOpened(a: Task, b: Task): number {
  return (
    (a.opened ?? "").localeCompare(b.opened ?? "") || a.id.localeCompare(b.id)
  );
}

/** One round's verify task, out of every verify task the check child
 * ever carried (T633, the rework of this node's own first attempt):
 * a round can be re-asked of the owner (`needs-judgment`) or time out
 * (`stale`) one or more times before it closes `closed` or `blocked`
 * — the task that actually judged the round — or, while still
 * unresolved, it is the most recent of those re-asks, standing in for
 * the round until one does. Pairing verify tasks with execute tasks
 * positionally, one per closed execute, let a re-ask or a stale
 * timeout consume a slot meant for the next round's own judgement,
 * shifting or dropping every pairing after it. */
function roundVerifies(verifyTasks: readonly Task[]): Task[] {
  const rounds: Task[] = [];
  let unresolved: Task[] = [];
  for (const verify of verifyTasks) {
    unresolved.push(verify);
    if (verify.status === "closed" || verify.status === "blocked") {
      rounds.push(verify);
      unresolved = [];
    }
  }
  if (unresolved.length > 0) {
    rounds.push(unresolved[unresolved.length - 1]!);
  }
  return rounds;
}

/** A node's own tasks split into preparation (every non-`execute` step
 * task: a plan or specify before the first execute, by far the usual
 * case, and any other step found directly on a work node) and its
 * iterations, computed at read, stored nowhere (criterion 1). */
function iterationsOf(
  node: Node,
  state: State,
  children: Map<string, Node[]>,
): { prep: Task[]; iterations: Iteration[] } {
  const own = state.tasks.filter((t) => t.node === node.id).sort(byOpened);
  const prep = own.filter((t) => t.step !== "execute");
  const executeTasks = own.filter((t) => t.step === "execute");
  const check = (children.get(node.id) ?? []).find((c) => c.kind === "check");
  const rounds = roundVerifies(
    check
      ? state.tasks
          .filter((t) => t.node === check.id && t.step === "verify")
          .sort(byOpened)
      : [],
  );
  let roundIdx = 0;
  const iterations = executeTasks.map((execute, i): Iteration => {
    let verify: Task | null = null;
    if (execute.status === "closed") {
      verify = rounds[roundIdx] ?? null;
      roundIdx += 1;
    }
    return { number: i + 1, execute, verify };
  });
  return { prep, iterations };
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** How long a half has been open, in the coarsest unit that reads as
 * at least one (criterion 3): minutes under an hour, hours under a
 * day, days otherwise. */
function elapsedSince(sinceIso: string, nowIso: string): string {
  const ms = Math.max(0, Date.parse(nowIso) - Date.parse(sinceIso));
  const [n, unit] =
    ms < HOUR_MS
      ? [Math.max(1, Math.round(ms / MINUTE_MS)), "minute"]
      : ms < DAY_MS
        ? [Math.max(1, Math.round(ms / HOUR_MS)), "hour"]
        : [Math.max(1, Math.round(ms / DAY_MS)), "day"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

interface OpenHalf {
  half: "execute" | "verify";
  since: string;
}

/** Which half of an iteration is still open, and since when
 * (criterion 3); null once the iteration has a conclusive verify
 * result, or when the node itself is no longer active (a node done or
 * parked before the check-node/verify step existed can carry a closed
 * execute task with no verify task, which is history, not something
 * in progress). */
function openHalfOf(
  it: Iteration,
  node: Node,
  nowIso: string,
): OpenHalf | null {
  if (!["executing", "verifying"].includes(node.stage)) return null;
  if (it.execute.status === "open") {
    return { half: "execute", since: it.execute.opened ?? nowIso };
  }
  if (it.verify === null) {
    if (it.execute.status !== "closed") return null;
    return { half: "verify", since: it.execute.closed ?? nowIso };
  }
  if (it.verify.status === "open") {
    return { half: "verify", since: it.verify.opened ?? nowIso };
  }
  return null;
}

/** The folded line's result word (criterion 2): "met" or "not met"
 * once a verify task judged it, otherwise what is known of its own
 * progress. */
function iterationResultLabel(it: Iteration, node: Node): string {
  if (it.verify) {
    if (it.verify.status === "closed") return "met";
    if (it.verify.status === "blocked") return "not met";
    return `verification ${it.verify.status}`;
  }
  if (it.execute.status === "open") return "in progress";
  if (it.execute.status !== "closed") return `execute ${it.execute.status}`;
  return ["executing", "verifying"].includes(node.stage)
    ? "awaiting verification"
    : "closed";
}

function iterationDateOf(it: Iteration): string | null {
  return it.verify?.closed ?? it.execute.closed ?? it.execute.opened ?? null;
}

function foldedIterationRow(
  it: Iteration,
  node: Node,
  owner: string,
  repo: string,
): string {
  const date = iterationDateOf(it);
  return [
    `<li data-iteration-number="${it.number}">`,
    `<a href="${escapeHtml(taskPagePath(owner, repo, it.execute.id))}">${it.number}</a>`,
    `: ${escapeHtml(iterationResultLabel(it, node))}`,
    date ? ` — ${escapeHtml(date)}` : "",
    "</li>",
  ].join("");
}

/** The decisions either half of this iteration raised (criterion 2),
 * read from the journal's own record of who raised what
 * (../model/decisionOrigins.ts): null `journalText` (it could not be
 * read) answers none, the same graceful fallback the merge-watch and
 * pull-request reads use elsewhere in this view. */
function decisionsRaisedBy(
  state: State,
  journalText: string | null,
  taskIds: readonly string[],
): Decision[] {
  if (journalText === null) return [];
  const origins = originsOfDecisions(journalText, state.decisions);
  return state.decisions.filter((d) => {
    const task = origins.get(d.id)?.task;
    return task !== null && task !== undefined && taskIds.includes(task);
  });
}

function iterationDecisionsHtml(decisions: readonly Decision[]): string {
  if (decisions.length === 0) return "";
  return [
    '<p class="note">Raised:</p>',
    '<ul class="plain" data-iteration-decisions>',
    ...decisions.map(
      (d) =>
        `<li data-decision-ref="${escapeHtml(d.id)}"><span class="id">${escapeHtml(d.id)}</span> ${richSpan(d.question)}</li>`,
    ),
    "</ul>",
  ].join("");
}

/** The latest iteration, open (criterion 2): the execute task's
 * summary and pull request with its check state (reusing
 * `pullRequestRow` and `pullRequestsBlock` exactly as the former flat
 * list did), the verification's result and summary, and any decision
 * either half raised. The showcase this criterion also asks for is
 * left out: its node (P5-N056, "A node's showcase, opened from the
 * node panel") had not merged when this was built, named at this
 * node's close. */
function latestIterationHtml(
  it: Iteration,
  node: Node,
  state: State,
  pullRequests: PullRequestPanelInfo[] | undefined,
  journalText: string | null,
  owner: string,
  repo: string,
  commit: PageCommit,
): string {
  const open = openHalfOf(it, node, commit.fetchedAt);
  const prInfo = it.execute.pr
    ? pullRequests?.find((p) => p.ref === it.execute.pr)
    : undefined;
  const progressHtml = open
    ? `<p class="note" data-iteration-open="${escapeHtml(open.half)}">${escapeHtml(open.half)} open, for ${escapeHtml(elapsedSince(open.since, commit.fetchedAt))}.</p>`
    : "";
  const verifyHtml = it.verify
    ? [
        `<p data-iteration-verify="${it.verify.status === "closed" ? "met" : it.verify.status === "blocked" ? "unmet" : escapeHtml(it.verify.status)}">`,
        `Verification ${it.verify.status === "closed" ? "found every criterion met" : it.verify.status === "blocked" ? "found one or more criteria unmet" : escapeHtml(it.verify.status)} `,
        `(<a href="${escapeHtml(taskPagePath(owner, repo, it.verify.id))}">${escapeHtml(it.verify.id)}</a>).</p>`,
        it.verify.summary
          ? `<p class="pre" data-iteration-verify-summary>${richText(it.verify.summary)}</p>`
          : "",
      ].join("")
    : !open && it.execute.status !== "closed"
      ? `<p class="note" data-iteration-verify="none">Execute closed ${escapeHtml(it.execute.status)}; waiting on the owner.</p>`
      : "";
  const decisions = decisionsRaisedBy(
    state,
    journalText,
    it.verify ? [it.execute.id, it.verify.id] : [it.execute.id],
  );
  return [
    `<div data-iteration-latest data-iteration-number="${it.number}">`,
    `<p data-iteration-task>Iteration ${it.number}: <a href="${escapeHtml(taskPagePath(owner, repo, it.execute.id))}">${escapeHtml(it.execute.id)}</a></p>`,
    it.execute.summary
      ? `<p class="pre" data-iteration-summary>${richText(it.execute.summary)}</p>`
      : "",
    pullRequestsBlock(prInfo ? [prInfo] : undefined),
    progressHtml,
    verifyHtml,
    iterationDecisionsHtml(decisions),
    "</div>",
  ].join("\n");
}

function prepSection(prep: Task[], owner: string, repo: string): string {
  if (prep.length === 0) return "";
  return [
    "<div data-panel-preparation>",
    "<h3>Preparation</h3>",
    '<div class="table-wrap"><table class="tasks">',
    "<thead><tr><th>Task</th><th>Step</th><th>Status</th><th>Model</th><th>Pull request</th><th>Summary</th></tr></thead>",
    "<tbody>",
    ...prep.map((t) => taskRow(t, owner, repo)),
    "</tbody></table></div>",
    "</div>",
  ].join("\n");
}

/** Every iteration (criterion 2): the latest open, earlier ones
 * folded shut behind a `<details>`, each one line of its number,
 * result and date. */
function iterationsHtml(
  iterations: Iteration[],
  node: Node,
  state: State,
  pullRequests: PullRequestPanelInfo[] | undefined,
  journalText: string | null,
  owner: string,
  repo: string,
  commit: PageCommit,
): string {
  if (iterations.length === 0) return "";
  const latest = iterations[iterations.length - 1]!;
  const earlier = iterations.slice(0, -1);
  const earlierHtml =
    earlier.length > 0
      ? [
          `<details data-iterations-earlier><summary>Earlier iterations (${earlier.length})</summary>`,
          '<ul class="plain">',
          ...earlier.map((it) => foldedIterationRow(it, node, owner, repo)),
          "</ul></details>",
        ].join("")
      : "";
  return [
    "<div data-panel-iterations>",
    latestIterationHtml(
      latest,
      node,
      state,
      pullRequests,
      journalText,
      owner,
      repo,
      commit,
    ),
    earlierHtml,
    "</div>",
  ].join("\n");
}

/** One of a node's pull requests, GitHub's check runs at its head
 * among them: criterion 1 of P5-N036, "each check's name and result
 * at its head". */
function checkRow(c: { name: string; conclusion: string | null }): string {
  return `<li data-check="${escapeHtml(c.name)}">${escapeHtml(c.name)}: ${escapeHtml(c.conclusion ?? "pending")}</li>`;
}

/** A pull request as the tasks section shows it (P5-N036, criterion
 * 1): open, merged or closed; whether it can be merged and, when not,
 * why in words; and its checks. A pull request GitHub could not be
 * read for shows "could not be read" instead, and never breaks the
 * panel (criterion 3). */
function pullRequestRow(info: PullRequestPanelInfo): string {
  const url = pullRequestUrl(info.ref);
  const link = url
    ? `<a href="${escapeHtml(url)}">${escapeHtml(info.ref)}</a>`
    : escapeHtml(info.ref);
  if (info.reason !== null) {
    return `<li data-pull-request="${escapeHtml(info.ref)}" data-pr-unreadable>${link}: could not be read: ${richText(info.reason)}</li>`;
  }
  const status = info.merged ? "merged" : info.open ? "open" : "closed";
  const mergeState =
    info.blockedWhy === null
      ? `<span data-pr-mergeable="true">can be merged</span>`
      : `<span class="error" data-pr-mergeable="false">cannot be merged: ${richText(info.blockedWhy)}</span>`;
  const checks =
    info.checks.length > 0
      ? `<ul class="plain" data-pr-checks>${info.checks.map(checkRow).join("")}</ul>`
      : "";
  return [
    `<li data-pull-request="${escapeHtml(info.ref)}" data-pr-status="${escapeHtml(status)}">`,
    `${link}: ${escapeHtml(status)}`,
    info.merged ? "" : `; ${mergeState}`,
    checks,
    "</li>",
  ].join("");
}

function pullRequestsBlock(
  pullRequests: PullRequestPanelInfo[] | undefined,
): string {
  if (!pullRequests || pullRequests.length === 0) return "";
  return `<ul class="plain" data-panel-pull-requests>${pullRequests.map(pullRequestRow).join("")}</ul>`;
}

/** Section 3, replacing the former flat task list (P5-N057, criterion
 * 4; the redesigned panel of P5-N050 had not merged when this was
 * built, so this still takes the present panel's Tasks section — the
 * pull request says so): preparation, then every iteration, the
 * latest open and earlier ones folded. */
function tasksSection(
  node: Node,
  state: State,
  children: Map<string, Node[]>,
  pullRequests: PullRequestPanelInfo[] | undefined,
  journalText: string | null,
  owner: string,
  repo: string,
  commit: PageCommit,
): string {
  const { prep, iterations } = iterationsOf(node, state, children);
  const body =
    prep.length === 0 && iterations.length === 0
      ? '<p class="note" data-empty>No task has run on this node.</p>'
      : [
          prepSection(prep, owner, repo),
          iterationsHtml(
            iterations,
            node,
            state,
            pullRequests,
            journalText,
            owner,
            repo,
            commit,
          ),
        ].join("\n");
  return [
    "<section data-panel-tasks>",
    "<h2>Tasks</h2>",
    body,
    "</section>",
  ].join("\n");
}

function dependenciesSection(
  node: Node,
  state: State,
  byId: Map<string, Node>,
  classes: Map<string, NodeClass>,
): string {
  const waitsOn = node.after
    .map((id) => byId.get(id))
    .filter((n): n is Node => n !== undefined);
  const neededBy = state.nodes.filter((n) => n.after.includes(node.id));
  return [
    "<section data-panel-deps>",
    "<h2>Dependencies</h2>",
    "<dl>",
    `<dt>Waits on</dt><dd data-field="waits-on">${dependencyList(waitsOn, classes, "nothing recorded")}</dd>`,
    `<dt>Needed by</dt><dd data-field="needed-by">${dependencyList(neededBy, classes, "nothing recorded")}</dd>`,
    "</dl>",
    "</section>",
  ].join("\n");
}

function noteSection(node: Node): string {
  if (!node.note) return "";
  return [
    "<details data-panel-note>",
    "<summary>Note</summary>",
    `<p class="note pre" data-note>${richText(node.note)}</p>`,
    "</details>",
  ].join("\n");
}

function panelHeader(node: Node, cls: NodeClass, commit: PageCommit): string {
  const stage =
    node.stage === "done" && node.done ? `done ${node.done}` : node.stage;
  return [
    '<div class="panel-head">',
    `<h1 data-panel-title>${escapeHtml(node.title)} <span class="id" data-node-id>${escapeHtml(node.id)}</span></h1>`,
    `<p>${classBadge(cls)} <span class="stage" data-stage>${escapeHtml(stage)}</span></p>`,
    `<p><a href="${escapeHtml(nodeHref(commit.owner, commit.repo, node.id, commit.requestedRef))}">Open the full page</a> · <button type="button" data-panel-close>Close</button></p>`,
    "</div>",
  ].join("\n");
}

/** The panel's content for one node, in the order above; nothing here
 * is a page, so it carries no `<header>`, no style and no script. */
export function renderNodePanel(
  state: State,
  node: Node,
  commit: PageCommit,
  pullRequests?: PullRequestPanelInfo[],
  journalText: string | null = null,
): string {
  const byId = nodesById(state);
  const classes = classifyAll(state);
  const children = childrenOf(state);
  const cls = classes.get(node.id)!;
  return [
    `<div class="panel" data-node-panel-content data-node-panel-for="${escapeHtml(node.id)}">`,
    panelHeader(node, cls, commit),
    needsSection(node, state, classes, pullRequests, commit.owner, commit.repo),
    criteriaSection(node, state, children, commit),
    tasksSection(
      node,
      state,
      children,
      pullRequests,
      journalText,
      commit.owner,
      commit.repo,
      commit,
    ),
    dependenciesSection(node, state, byId, classes),
    noteSection(node),
    "</div>",
  ].join("\n");
}

/** The panel's answer for an ID the state at this commit does not
 * name, or a project outside this deployment: a short fragment the
 * script shows in place of the panel (V9's node-page rule, carried to
 * the fragment). */
export function renderNodePanelNotFound(what: string): string {
  return `<div class="panel" data-node-panel-content data-node-panel-error><p class="error" data-error>${escapeHtml(what)}</p></div>`;
}

/** The panel's answer when the state file itself could not be read:
 * the same shape as the not-found fragment, so the script's one
 * failure handler covers both. */
export function renderNodePanelError(message: string): string {
  return `<div class="panel" data-node-panel-content data-node-panel-error><p class="error" data-error>${escapeHtml(message)}</p></div>`;
}
