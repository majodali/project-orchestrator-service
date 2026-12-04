/**
 * The node panel, fetched beside the tree when a node is selected
 * (node P5-N017; the specification of P5-N003, "The node panel" and
 * "The path", X1). One fragment of HTML, not a page: `GET
 * /view/<owner>/<repo>/api/node/<id>` (./routes.ts) answers it, and
 * the view's script (./appScript.ts) injects it beside the tree in
 * place of a navigation.
 *
 * Sections in the fixed order node P5-N069's specification gives
 * (P5-N050's specification, "The panel"), the first two open and the
 * rest folded shut: (1) what the node needs from the owner — its
 * hold, its lifecycle actions, its open decisions; (2) its outcome
 * and criteria, with the node's pull-request check state and, where
 * no met count exists (no field records one yet), the one met-or-not
 * judgement its check child's last verify task carries (P5-N003's
 * "Which criteria are met, today and later"; P5-N036); (3) its
 * showcase, when its latest task carries one (P5-N056); (4) its
 * tasks, as the flat list until P5-N057's iteration grouping merges;
 * (5) its dependencies, each a link that selects that node rather
 * than navigating to it, which also highlights them in the tree (item
 * 7, X6: appScript.ts); (6) its note. Sections 3 to 6 are `<details>`,
 * folded shut; 1 and 2 are plain, always open.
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
import { decisionSummaryText } from "../model/decisionSummary.js";
import {
  originsOfDecisions,
  type DecisionOrigin,
} from "../model/decisionOrigins.js";
import type { MergeRule } from "../model/loop.js";
import { parseRunJournal } from "../model/runLedger.js";
import type {
  Decision,
  Node,
  ShowcaseEntry,
  State,
  Task,
} from "../model/schema.js";
import {
  decisionDiscussForm,
  decisionForm,
  nodeActionForms,
} from "./actions.js";
import type { PageCommit } from "./html.js";
import { blobUrl, escapeHtml, richText } from "./html.js";
import {
  classBadge,
  nodeAttentionPath,
  nodeHref,
  nodeRevertedPath,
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

/** One task's showcase, each entry a link that opens in the browser
 * (P5-N056, criteria 2 and 5): `target="_blank"` with no `opener`, so
 * the entry navigates in its own tab rather than replacing the panel. */
function showcaseList(
  taskId: string,
  entries: readonly ShowcaseEntry[],
  showcaseLink: (taskId: string, path: string) => string,
): string {
  const rows = entries.map((e) => {
    const href = showcaseLink(taskId, e.path);
    const label = e.report ? `${e.title} (report)` : e.title;
    return `<li data-showcase-entry="${escapeHtml(e.path)}"><a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a></li>`;
  });
  return `<ul class="plain" data-showcase-list>${rows.join("")}</ul>`;
}

/** The exact sentence `task_close` gives a decision it opens from an
 * ask (src/model/loop.ts's `openAsks`): read here, never written, to
 * find the task a decision's context names (criterion 5 of P5-N056). */
const ASKED_BY_AT_CLOSE = /^Asked by (T\d+) at close\.$/;

/** The task that asked `d`, when its own rationale names one exactly
 * as `task_close` writes it; undefined for a decision opened any
 * other way (`node_add`'s or `decision_open`'s own, or an imported
 * one). */
function askingTaskOf(d: Decision, state: State): Task | undefined {
  const m = d.rationale ? ASKED_BY_AT_CLOSE.exec(d.rationale) : null;
  return m ? state.tasks.find((t) => t.id === m[1]) : undefined;
}

/** A decision's context lists the showcase of the task that asked it
 * (P5-N056, criterion 5): nothing when that task carries none, or
 * `showcaseLink` is unavailable (the panel still renders without it). */
function decisionShowcase(
  d: Decision,
  state: State,
  showcaseLink: ((taskId: string, path: string) => string) | undefined,
): string {
  const task = askingTaskOf(d, state);
  const entries = task?.showcase ?? [];
  if (!task || entries.length === 0 || !showcaseLink) return "";
  return `<p class="note">Showcase, from ${escapeHtml(task.id)}:</p>${showcaseList(task.id, entries, showcaseLink)}`;
}

/** A link to the task that asked a decision, with its close summary
 * (item 2's "the task that asked, with its close summary"); absent
 * when the journal carries no origin for it (a decision predating the
 * journal, or opened some other way). */
function decisionTaskLine(
  state: State,
  origin: DecisionOrigin | undefined,
  owner: string,
  repo: string,
): string {
  const taskId = origin?.task ?? null;
  if (taskId === null) {
    return `<p class="note" data-decision-task>No task recorded for this decision.</p>`;
  }
  const task = state.tasks.find((t) => t.id === taskId);
  const link = `<a href="${escapeHtml(taskPagePath(owner, repo, taskId))}">${escapeHtml(taskId)}</a>`;
  const summary = task?.summary ? `: ${richSpan(task.summary)}` : "";
  return `<p data-decision-task>Asked by ${link}${summary}</p>`;
}

/** The decision's full context (item 2): its own question, every
 * option, the default, the rationale, the task that asked it with its
 * close summary, the node's own pull requests with their check state,
 * and the asking task's showcase (P5-N056) — shown only once "View
 * context" is opened, and never beside the summary alone. */
function decisionContextBody(
  d: Decision,
  state: State,
  origin: DecisionOrigin | undefined,
  owner: string,
  repo: string,
  pullRequests: PullRequestPanelInfo[] | undefined,
  showcaseLink: ((taskId: string, path: string) => string) | undefined,
): string {
  const options =
    d.options.length > 0
      ? `<ul class="plain" data-decision-options>${d.options.map((o) => `<li>${richSpan(o)}</li>`).join("")}</ul>`
      : `<p class="note" data-decision-options>No options recorded.</p>`;
  const dflt = d.default
    ? `<p data-decision-default>Default: ${richSpan(d.default)}</p>`
    : "";
  const rationale = d.rationale
    ? `<p class="note" data-decision-rationale>${richSpan(d.rationale)}</p>`
    : "";
  return [
    `<div data-decision-context-body>`,
    `<p class="pre" data-decision-question>${richText(d.question)}</p>`,
    options,
    dflt,
    rationale,
    decisionTaskLine(state, origin, owner, repo),
    pullRequestsBlock(pullRequests),
    decisionShowcase(d, state, showcaseLink),
    "</div>",
  ].join("\n");
}

/** An open decision: its own short summary, the "Discuss with the
 * assistant" button, and "View context" — a plain disclosure, so it
 * opens with no script running too — which alone carries the full
 * question, the options, the default, the rationale, the task that
 * asked and the node's pull requests, and only inside that the form
 * that closes it (criterion 2: the answer buttons are shown only
 * there, never beside the summary alone). A decision already answered
 * is not the owner's to act on, so it stays off the panel (item 3:
 * most decisions are answered in a session, and this is just what is
 * left for the view). */
function openDecisionRow(
  d: Decision,
  state: State,
  origin: DecisionOrigin | undefined,
  owner: string,
  repo: string,
  pullRequests: PullRequestPanelInfo[] | undefined,
  showcaseLink: ((taskId: string, path: string) => string) | undefined,
): string {
  const summary = decisionSummaryText(d);
  return [
    `<li id="${escapeHtml(d.id)}" data-decision="${escapeHtml(d.id)}">`,
    `<span class="id">${escapeHtml(d.id)}</span> ${richSpan(summary)}`,
    decisionDiscussForm(d, owner, repo),
    `<details data-decision-context>`,
    "<summary>View context</summary>",
    decisionContextBody(
      d,
      state,
      origin,
      owner,
      repo,
      pullRequests,
      showcaseLink,
    ),
    decisionForm(d, owner, repo),
    "</details>",
    "</li>",
  ].join("\n");
}

function needsSection(
  node: Node,
  state: State,
  classes: Map<string, NodeClass>,
  pullRequests: PullRequestPanelInfo[] | undefined,
  owner: string,
  repo: string,
  origins: Map<string, DecisionOrigin>,
  showcaseLink: ((taskId: string, path: string) => string) | undefined,
  hasRunStarted: boolean,
  setting?: MergeRule,
): string {
  const hold = node.hold
    ? `<p class="hold pre" data-hold>${richText(node.hold.reason)}</p>`
    : classes.get(node.id) === "gated"
      ? `<p class="hold pre" data-hold>${richText(attentionReason(node, nodesById(state)))}</p>`
      : "";
  const actions = nodeActionForms(
    node,
    state,
    owner,
    repo,
    pullRequests,
    setting,
  );
  const attention = attentionForm(node, owner, repo, hasRunStarted);
  const open = state.decisions.filter(
    (d) => d.node === node.id && d.chosen === null,
  );
  const decisionsHtml =
    open.length > 0
      ? `<p class="note">Open decisions:</p><ul class="plain" data-panel-decisions>${open.map((d) => openDecisionRow(d, state, origins.get(d.id), owner, repo, pullRequests, showcaseLink)).join("")}</ul>`
      : "";
  const nothing =
    hold === "" && actions === "" && attention === "" && decisionsHtml === "";
  return [
    "<section data-panel-needs>",
    "<h2>What this needs from you</h2>",
    nothing ? '<p class="note" data-empty>Nothing needs you here.</p>' : "",
    hold,
    actions,
    attention,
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
 * later" (P5-N003's specification) requires. Also the node's
 * pull-request check state (P5-N036) and, since no field records a
 * met count yet, the check child's one verify judgement (P5-N069,
 * criterion 2). */
function criteriaSection(
  node: Node,
  state: State,
  children: Map<string, Node[]>,
  commit: PageCommit,
  pullRequests: PullRequestPanelInfo[] | undefined,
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
    pullRequestsBlock(pullRequests, {
      owner: commit.owner,
      repo: commit.repo,
      nodeId: node.id,
    }),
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
/** The owner's mark that a merged pull request was reverted (P6-N011,
 * "The counts"): nothing in the service reads a revert from GitHub,
 * so this one-click form is the only way the figure moves. Shown only
 * where the caller names the node the pull request belongs to — the
 * node's own criteria section, never a decision's borrowed context. */
function revertedForm(
  ref: string,
  ctx: { owner: string; repo: string; nodeId: string } | undefined,
): string {
  if (!ctx) return "";
  return [
    `<form class="act" method="post" action="${escapeHtml(nodeRevertedPath(ctx.owner, ctx.repo, ctx.nodeId))}" data-pr-reverted-form="${escapeHtml(ref)}">`,
    `<input type="hidden" name="pr" value="${escapeHtml(ref)}">`,
    `<button type="submit">Mark reverted</button>`,
    "</form>",
  ].join("");
}

function pullRequestRow(
  info: PullRequestPanelInfo,
  revertedCtx?: { owner: string; repo: string; nodeId: string },
): string {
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
    info.merged ? revertedForm(info.ref, revertedCtx) : "",
    "</li>",
  ].join("");
}

function pullRequestsBlock(
  pullRequests: PullRequestPanelInfo[] | undefined,
  revertedCtx?: { owner: string; repo: string; nodeId: string },
): string {
  if (!pullRequests || pullRequests.length === 0) return "";
  return `<ul class="plain" data-panel-pull-requests>${pullRequests.map((p) => pullRequestRow(p, revertedCtx)).join("")}</ul>`;
}

/** The owner's own estimate of attention, in minutes, on a budgeted
 * node's current run (P6-N011, "The owner's own estimate in
 * minutes"; spec criterion 4): absent before a `run-started` line
 * stands for the node, present after it, and kept present after the
 * run ends too, because the owner enters the figure when they write
 * the report. */
function attentionForm(
  node: Node,
  owner: string,
  repo: string,
  hasRunStarted: boolean,
): string {
  if (node.budget === undefined || !hasRunStarted) return "";
  return [
    `<form class="act" method="post" action="${escapeHtml(nodeAttentionPath(owner, repo, node.id))}" data-attention-form>`,
    `<label>Your attention on this run, in minutes: <input type="number" name="minutes" min="1" step="1" required></label>`,
    `<button type="submit">Record</button>`,
    "</form>",
  ].join("");
}

function tasksSection(
  node: Node,
  state: State,
  owner: string,
  repo: string,
): string {
  const own = state.tasks
    .filter((t) => t.node === node.id)
    .sort((a, b) => a.id.localeCompare(b.id));
  const body =
    own.length === 0
      ? '<p class="note" data-empty>No task has run on this node.</p>'
      : [
          '<div class="table-wrap"><table class="tasks">',
          "<thead><tr><th>Task</th><th>Step</th><th>Status</th><th>Model</th><th>Pull request</th><th>Summary</th></tr></thead>",
          "<tbody>",
          ...own.map((t) => taskRow(t, owner, repo)),
          "</tbody></table></div>",
        ].join("\n");
  return [
    "<details data-panel-tasks>",
    "<summary>Tasks</summary>",
    body,
    "</details>",
  ].join("\n");
}

/** Section between criteria and tasks: the latest task's showcase
 * (P5-N056, criterion 2) — nothing when it carries none, or
 * `showcaseLink` is unavailable. */
function showcaseSection(
  node: Node,
  state: State,
  showcaseLink: ((taskId: string, path: string) => string) | undefined,
): string {
  if (!showcaseLink) return "";
  const own = state.tasks
    .filter((t) => t.node === node.id)
    .sort((a, b) => a.id.localeCompare(b.id));
  const latest = own[own.length - 1];
  const entries = latest?.showcase ?? [];
  if (!latest || entries.length === 0) return "";
  return [
    "<details data-panel-showcase>",
    "<summary>Showcase</summary>",
    `<p class="note">From ${escapeHtml(latest.id)}:</p>`,
    showcaseList(latest.id, entries, showcaseLink),
    "</details>",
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
    "<details data-panel-deps>",
    "<summary>Dependencies</summary>",
    "<dl>",
    `<dt>Waits on</dt><dd data-field="waits-on">${dependencyList(waitsOn, classes, "nothing recorded")}</dd>`,
    `<dt>Needed by</dt><dd data-field="needed-by">${dependencyList(neededBy, classes, "nothing recorded")}</dd>`,
    "</dl>",
    "</details>",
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
 * is a page, so it carries no `<header>`, no style and no script.
 * `journalText` is the journal at this page's own commit, read the
 * same way `open_decisions` reads it (src/model/decisionOrigins.ts),
 * for each open decision's "the task that asked" (item 2); absent or
 * unreadable answers no origin for any of them, same as a decision
 * the journal itself carries none for. */
export function renderNodePanel(
  state: State,
  node: Node,
  commit: PageCommit,
  pullRequests?: PullRequestPanelInfo[],
  journalText?: string | null,
  showcaseLink?: (taskId: string, path: string) => string,
  setting?: MergeRule,
): string {
  const byId = nodesById(state);
  const classes = classifyAll(state);
  const children = childrenOf(state);
  const cls = classes.get(node.id)!;
  const origins =
    journalText != null
      ? originsOfDecisions(journalText, state.decisions)
      : new Map<string, DecisionOrigin>();
  const hasRunStarted =
    node.budget !== undefined && journalText != null
      ? parseRunJournal(journalText).runStarted.some((r) => r.node === node.id)
      : false;
  return [
    `<div class="panel" data-node-panel-content data-node-panel-for="${escapeHtml(node.id)}">`,
    panelHeader(node, cls, commit),
    needsSection(
      node,
      state,
      classes,
      pullRequests,
      commit.owner,
      commit.repo,
      origins,
      showcaseLink,
      hasRunStarted,
      setting,
    ),
    criteriaSection(node, state, children, commit, pullRequests),
    showcaseSection(node, state, showcaseLink),
    tasksSection(node, state, commit.owner, commit.repo),
    dependenciesSection(node, state, byId, classes),
    noteSection(node),
    "</div>",
  ].join("\n");
}

/** The panel's content with nothing selected (node P5-N068, C6, "The
 * owner's queue in the empty panel"): every open decision, every
 * start waiting on approval and every held node, each a link that
 * selects its node — "what the owner has to act on" (the plan and the
 * specification, "The panel"). One row per decision, even when two
 * name the same node: the counts are over decisions and nodes, not
 * over distinct nodes. A decision on no node has no node to link, so
 * it is left to the tree's own project-decisions section
 * (../view/treePage.ts); a decision on a hidden check node still
 * links to it, since the panel opens any node's id regardless of
 * whether the tree shows its row. "Waiting on approval" and "held"
 * are counted over work nodes only, the convention the status chips
 * and the index page's own counts already use (a check node counts
 * in no total): a check node's own hold is either an owner's question
 * (gated, left to the node it verifies, which is itself not held) or
 * a failed verification handed back for automatic rework (blocked),
 * neither of which is this queue's business. */
export function renderOwnerQueue(state: State): string {
  const byId = nodesById(state);
  const classes = classifyAll(state);

  const decisionRows = state.decisions
    .filter((d) => d.chosen === null && d.node !== null)
    .map((d) => byId.get(d.node!))
    .filter((n): n is Node => n !== undefined)
    .map((n) => nodeSelectLink(n, classes.get(n.id)!));

  const approvalRows = state.nodes
    .filter(
      (n) =>
        n.kind !== "check" && n.hold === null && classes.get(n.id) === "gated",
    )
    .map((n) => nodeSelectLink(n, classes.get(n.id)!));

  const heldRows = state.nodes
    .filter((n) => n.kind !== "check" && n.hold !== null)
    .map((n) => nodeSelectLink(n, classes.get(n.id)!));

  const group = (label: string, key: string, rows: string[]): string =>
    [
      `<section data-queue-group="${key}">`,
      `<h2>${escapeHtml(label)} <span class="dcount" data-queue-count="${key}">${rows.length}</span></h2>`,
      rows.length > 0
        ? `<ul class="plain" data-queue-list="${key}">${rows.join("")}</ul>`
        : `<p class="note" data-empty>None.</p>`,
      "</section>",
    ].join("\n");

  return [
    '<div class="panel" data-node-panel-content data-owner-queue>',
    "<h1>The owner's queue</h1>",
    group("Open decisions", "decisions", decisionRows),
    group("Starts waiting on approval", "approval", approvalRows),
    group("Held", "held", heldRows),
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
