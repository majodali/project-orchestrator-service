/**
 * The node page, `GET /view/node/<node ID>` (the rebuild plan,
 * milestone 2): one node of the state file at one commit. Its place in
 * the tree, its class and stage, its outcome, what it waits on and
 * what waits on it, its documents at the page's SHA, its decisions and
 * its tasks. No criteria labels and no rulings. Since the rebuild's
 * milestone 4 an open decision carries the form that closes it, and
 * the lifecycle actions open on the node are one click each
 * (./actions.ts).
 */

import {
  NODE_CLASS_LABELS,
  attentionReason,
  childrenOf,
  classifyAll,
  nodesById,
  type NodeClass,
} from "../model/check.js";
import type { MergeRule } from "../model/loop.js";
import { reviewFilePath, reviewRoundsOf } from "../model/reviewFile.js";
import type { Decision, Node, State, Task } from "../model/schema.js";
import {
  quietTaskBadges,
  type QuietTaskBadge,
} from "../model/quietTaskBadges.js";
import { openTaskDeadlines, type Deadline } from "../model/taskDeadline.js";
import type { TaskLivenessSettings } from "../model/taskLiveness.js";
import type { Project } from "../projects.js";
import {
  committedLine,
  decisionForm,
  decisionNoticeForm,
  decisionRerunForms,
  nodeActionsSection,
  nodeNoticeSection,
} from "./actions.js";
import type { PageCommit } from "./html.js";
import {
  blobUrl,
  escapeHtml,
  pageHeader,
  pageShell,
  projectSelect,
  richText,
  sourceLine,
  viewLink,
} from "./html.js";
import {
  classBadge,
  deploymentWaitsSection,
  elapsedSince,
  failedWatchesSection,
  liveWatchesSection,
  nodeHref,
  nodePagePath,
  pullRequestUrl,
  projectPath,
  taskPagePath,
  taskSessionCell,
} from "./parts.js";
import type { FailedWatch } from "./mergeWatchFailures.js";
import { openWaitsFromJournal, waitsForNode } from "./deploymentWaits.js";
import type { LiveWatch } from "../watch/ledger.js";

function field(name: string, heading: string, body: string): string {
  return `<dt>${escapeHtml(heading)}</dt><dd data-field="${name}">${body}</dd>`;
}

/** An author's free text, with its line breaks and blank lines shown
 * as written and a backtick run in the page's code style (P2-N077). */
function richSpan(value: string, extraClass = ""): string {
  return `<span class="pre${extraClass ? ` ${extraClass}` : ""}">${richText(value)}</span>`;
}

function nodeRef(
  n: Node,
  classes: Map<string, NodeClass>,
  commit: PageCommit,
): string {
  return `${classBadge(classes.get(n.id)!)} <a href="${escapeHtml(nodeHref(commit.owner, commit.repo, n.id, commit.requestedRef))}">${escapeHtml(n.title)}</a> <span class="id">${escapeHtml(n.id)}</span>`;
}

function nodeRefs(
  nodes: Node[],
  classes: Map<string, NodeClass>,
  commit: PageCommit,
  empty: string,
): string {
  if (nodes.length === 0)
    return `<span class="note">${escapeHtml(empty)}</span>`;
  return `<ul class="plain">${nodes.map((n) => `<li>${nodeRef(n, classes, commit)}</li>`).join("")}</ul>`;
}

function crumbs(
  node: Node,
  byId: Map<string, Node>,
  commit: PageCommit,
): string {
  const chain: Node[] = [];
  let p = node.parent === null ? undefined : byId.get(node.parent);
  while (p) {
    chain.unshift(p);
    p = p.parent === null ? undefined : byId.get(p.parent);
  }
  const parts = [
    `<a href="${escapeHtml(viewLink(projectPath(commit.owner, commit.repo), commit.requestedRef))}">Plan</a>`,
  ];
  for (const c of chain) {
    parts.push(
      `<a href="${escapeHtml(nodeHref(commit.owner, commit.repo, c.id, commit.requestedRef))}">${escapeHtml(c.title)}</a>`,
    );
  }
  return `<p class="crumbs" data-crumbs>${parts.join(" › ")}</p>`;
}

function documentsField(node: Node, commit: PageCommit): string {
  const links: string[] = [];
  for (const [label, p] of [
    ["plan", node.docs.plan],
    ["spec", node.docs.spec],
  ] as const) {
    if (p) {
      links.push(
        `<a data-document="${label}" href="${escapeHtml(blobUrl(commit, commit.sha, p))}" target="_blank" rel="noopener">${escapeHtml(label)}: ${escapeHtml(p)}</a>`,
      );
    }
  }
  return links.length > 0
    ? links.join("<br>")
    : '<span class="note">none</span>';
}

function decisionRow(
  d: Decision,
  owner: string,
  repo: string,
  failedWatches: readonly FailedWatch[],
): string {
  const status =
    d.chosen === null
      ? `<span class="badge c-gated">open</span> ${d.default ? `default: ${richSpan(d.default)}` : ""}`
      : `<span class="badge c-done">${d.standing ? "standing" : "closed"}</span> ${richSpan(d.chosen)}${d.decided ? ` <span class="note">(${escapeHtml(d.decided)})</span>` : ""}`;
  const source = d.source
    ? `<br><span class="note">${escapeHtml(d.source)}</span>`
    : "";
  const answeredBy =
    d.chosen !== null && d.answeredBy
      ? `<br><span class="note" data-answered-by>answered by ${escapeHtml(d.answeredBy)}</span>`
      : "";
  const ownerWords = d.ownerWords
    ? `<br><span class="note" data-owner-words>the owner: ${richSpan(d.ownerWords)}</span>`
    : "";
  const replacedBy = d.replacedBy
    ? `<br><span class="note" data-replaced-by>replaced by <a href="#${escapeHtml(d.replacedBy)}">${escapeHtml(d.replacedBy)}</a>, which governs</span>`
    : "";
  const replaces = d.replaces
    ? `<br><span class="note" data-replaces>replaces <a href="#${escapeHtml(d.replaces)}">${escapeHtml(d.replaces)}</a></span>`
    : "";
  const approvedBy = d.approvedBy
    ? `<br><span class="note" data-approved-by>closed under <a href="#${escapeHtml(d.approvedBy)}">${escapeHtml(d.approvedBy)}</a></span>`
    : "";
  return `<li id="${escapeHtml(d.id)}" data-decision="${escapeHtml(d.id)}"><span class="id">${escapeHtml(d.id)}</span> ${richSpan(d.question)}<br>${status}${d.rationale ? `<br>${richSpan(d.rationale, "note")}` : ""}${answeredBy}${ownerWords}${approvedBy}${replaces}${replacedBy}${source}${decisionRerunForms(d, failedWatches, owner, repo)}${decisionForm(d, owner, repo)}${decisionNoticeForm(d, owner, repo)}</li>`;
}

function decisionsSection(
  node: Node,
  state: State,
  owner: string,
  repo: string,
  failedWatches: readonly FailedWatch[],
): string {
  const own = state.decisions.filter((d) => d.node === node.id);
  if (own.length === 0) return "";
  const open = own.filter((d) => d.chosen === null);
  const closed = own.filter((d) => d.chosen !== null);
  return [
    "<section data-decisions>",
    "<h2>Decisions</h2>",
    '<ul class="plain">',
    ...open.map((d) => decisionRow(d, owner, repo, failedWatches)),
    ...closed.map((d) => decisionRow(d, owner, repo, failedWatches)),
    "</ul>",
    "</section>",
  ].join("\n");
}

/** The quiet-task badge (P2-N211, criterion 3): the same `badge
 * c-blocked` convention `src/view/highlightsPanel.ts` already shows
 * for `data-highlights-stale` — no new panel, no new style. */
function quietBadge(badge: QuietTaskBadge | undefined): string {
  if (!badge) return "";
  return ` <span class="badge c-blocked" data-quiet-badge>quiet ${escapeHtml(String(badge.minutesQuiet))}m${badge.session ? ` (${escapeHtml(badge.session)})` : ""}</span>`;
}

/** An open task's last activity, its `lastUpdate` note and ETA, and
 * the deadline it will close at (P2-N272, criterion 1), beside
 * `quietBadge` above (criterion 3): `deadline` absent for everything
 * but an open task with a clock (criterion 4), and `t.lastUpdate`
 * absent until the session reports progress (also criterion 4) —
 * each renders only the facts it has, never an empty one. */
function taskDeadlineFacts(
  t: Task,
  deadline: Deadline,
  nowIso: string,
): string {
  return [
    `Last activity ${escapeHtml(elapsedSince(deadline.lastActivity, nowIso))} ago.`,
    t.lastUpdate ? richText(t.lastUpdate.note) : "",
    t.lastUpdate?.etaAt ? `ETA ${escapeHtml(t.lastUpdate.etaAt)}.` : "",
    `Deadline ${escapeHtml(deadline.at)} (${escapeHtml(deadline.from)}).`,
  ]
    .filter((s) => s !== "")
    .join(" ");
}

/** The detail row under an open task's own row in the tasks table
 * (P2-N272, criterion 1), colspan across every column — the same
 * `<tr><td colspan>` convention `./flowsPage.ts` already uses for its
 * own empty-state row. Nothing when `deadline` is absent: the task is
 * not open, or carries no clock (criterion 4). */
function taskDeadlineRow(
  t: Task,
  deadline: Deadline | undefined,
  nowIso: string,
  columns: number,
): string {
  if (!deadline) return "";
  return `<tr data-task-deadline-for="${escapeHtml(t.id)}"><td colspan="${columns}" class="note pre" data-task-deadline data-deadline-at="${escapeHtml(deadline.at)}" data-deadline-from="${escapeHtml(deadline.from)}">${taskDeadlineFacts(t, deadline, nowIso)}</td></tr>`;
}

function taskRow(t: Task, commit: PageCommit, quiet?: QuietTaskBadge): string {
  const pr = t.pr ? pullRequestUrl(t.pr) : null;
  const prCell = t.pr
    ? pr
      ? `<a href="${escapeHtml(pr)}" target="_blank" rel="noopener">${escapeHtml(t.pr)}</a>`
      : escapeHtml(t.pr)
    : "";
  return [
    `<tr data-task="${escapeHtml(t.id)}"${quiet ? ` data-quiet="${quiet.minutesQuiet}"` : ""}>`,
    `<td><a href="${escapeHtml(viewLink(taskPagePath(commit.owner, commit.repo, t.id), commit.requestedRef))}">${escapeHtml(t.id)}</a></td>`,
    `<td>${escapeHtml(t.step)}</td>`,
    `<td>${escapeHtml(t.status)}${quietBadge(quiet)}</td>`,
    `<td>${escapeHtml(t.opened?.slice(0, 10) ?? "")}</td>`,
    `<td>${escapeHtml(t.closed?.slice(0, 10) ?? "")}</td>`,
    `<td>${prCell}</td>`,
    `<td data-session>${taskSessionCell(t.session)}</td>`,
    `<td class="pre">${richText(t.summary ?? "")}</td>`,
    "</tr>",
  ].join("");
}

/** Every review round of `node`, newest first, each linking its file
 * in the state repository (P6-N052, criterion 8): the verified node's
 * own id names the file's folder, whether `node` is that node or, on
 * a check node's own page, its parent. */
function reviewRoundsSection(
  node: Node,
  state: State,
  commit: PageCommit,
  children: Map<string, Node[]>,
): string {
  const verifiedNodeId =
    node.kind === "check" ? (node.parent ?? node.id) : node.id;
  const rounds = [...reviewRoundsOf(state, node, children)].sort(
    (a, b) => b.round - a.round,
  );
  const body =
    rounds.length === 0
      ? '<p class="note" data-empty>No review round yet.</p>'
      : [
          '<ul class="reviews" data-reviews>',
          ...rounds.map((r) => {
            const href = blobUrl(
              commit,
              commit.sha,
              reviewFilePath(verifiedNodeId, r.round, r.task.id),
            );
            return [
              `<li data-review-round="${r.round}">`,
              `<a href="${escapeHtml(href)}" target="_blank" rel="noopener">round ${r.round}</a>`,
              ` — ${escapeHtml(r.task.id)}, ${escapeHtml(r.task.status)}`,
              r.task.closed
                ? `, ${escapeHtml(r.task.closed.slice(0, 10))}`
                : "",
              "</li>",
            ].join("");
          }),
          "</ul>",
        ].join("\n");
  return [
    "<section data-reviews-section>",
    "<h2>Reviews</h2>",
    body,
    "</section>",
  ].join("\n");
}

function tasksSection(
  node: Node,
  state: State,
  commit: PageCommit,
  journalText?: string | null,
  taskLivenessSettings?: TaskLivenessSettings,
): string {
  const own = state.tasks
    .filter((t) => t.node === node.id)
    .sort((a, b) => a.id.localeCompare(b.id));
  const quiet = quietTaskBadges(journalText ?? null, own);
  const deadlines = taskLivenessSettings
    ? openTaskDeadlines(own, node, journalText ?? null, taskLivenessSettings)
    : new Map<string, Deadline>();
  const body =
    own.length === 0
      ? '<p class="note" data-empty>No task has run on this node.</p>'
      : [
          '<div class="table-wrap"><table class="tasks">',
          "<thead><tr><th>Task</th><th>Step</th><th>Status</th><th>Opened</th><th>Closed</th><th>Pull request</th><th>Session</th><th>Summary</th></tr></thead>",
          "<tbody>",
          ...own.flatMap((t) => [
            taskRow(t, commit, quiet.get(t.id)),
            taskDeadlineRow(t, deadlines.get(t.id), commit.fetchedAt, 8),
          ]),
          "</tbody></table></div>",
        ].join("\n");
  return ["<section data-tasks>", "<h2>Tasks</h2>", body, "</section>"].join(
    "\n",
  );
}

/**
 * The node page's own main content, apart from its header and source
 * line (./html.ts): what the full page and the write routes' answer
 * (X4 of the specification of P5-N003) both need, so a write to this
 * node can patch the page the form was posted from in place rather
 * than serve it again whole. Nothing here is a page: no `<main>` tag,
 * no style and no script.
 */
export function renderNodeMain(
  state: State,
  node: Node,
  commit: PageCommit,
  committed?: string,
  liveWatches: readonly LiveWatch[] = [],
  setting?: MergeRule,
  journalText?: string | null,
  failedWatches: readonly FailedWatch[] = [],
  taskLivenessSettings?: TaskLivenessSettings,
): string {
  const byId = nodesById(state);
  const classes = classifyAll(state);
  const children = childrenOf(state);
  const cls = classes.get(node.id)!;
  const waitsOn = node.after
    .map((d) => byId.get(d))
    .filter((n): n is Node => n !== undefined);
  const neededBy = state.nodes.filter((n) => n.after.includes(node.id));
  const parent = node.parent === null ? undefined : byId.get(node.parent);
  const stage =
    node.stage === "done" && node.done ? `done ${node.done}` : node.stage;
  // A failed verification holds its check node, and that hold is the
  // loop's, not a question for the owner: say so where it is shown.
  const failedCheck = node.kind === "check" && node.hold?.kind === "blocked";
  const hold = failedCheck
    ? `<p class="hold pre" data-hold data-failed-check>verification failed: ${richText(node.hold!.reason)}</p><p class="note" data-rework>The rework is offered on ${parent ? `${escapeHtml(parent.title)} (${escapeHtml(parent.id)})` : "the verified node"} and starts without you. To overrule the verification, accept the review on that node.</p>`
    : node.hold
      ? `<p class="hold pre" data-hold>${escapeHtml(node.hold.kind)}: ${richText(node.hold.reason)}</p>`
      : cls === "gated"
        ? `<p class="hold pre" data-hold>${richText(attentionReason(node, byId))}</p>`
        : "";
  return [
    committedLine(commit, committed, commit.sha, true),
    crumbs(node, byId, commit),
    `<h1 data-title>${node.kind === "check" ? '<span class="kind" data-kind="check">check</span> ' : ""}${escapeHtml(node.title)}<span class="id" data-node-id>${escapeHtml(node.id)}</span></h1>`,
    `<p>${classBadge(cls)} <span class="stage" data-stage>${escapeHtml(stage)}</span>${cls === "done" || cls === "parked" ? "" : ` <span class="note">${escapeHtml(NODE_CLASS_LABELS[cls])}</span>`}</p>`,
    hold,
    node.outcome
      ? `<p class="outcome" data-outcome>${escapeHtml(node.outcome)}</p>`
      : '<p class="note" data-outcome>No outcome sentence recorded yet.</p>',
    node.note ? `<p class="note pre" data-note>${richText(node.note)}</p>` : "",
    '<div class="columns">',
    "<section>",
    "<h2>Position</h2>",
    "<dl>",
    field(
      "parent",
      "Parent",
      parent
        ? nodeRef(parent, classes, commit)
        : '<span class="note">a top-level line of work</span>',
    ),
    ...((node.repository ?? state.project) !== state.project
      ? [field("repository", "Repository", escapeHtml(node.repository!))]
      : []),
    field(
      "children",
      "Children",
      nodeRefs(
        (children.get(node.id) ?? []).filter((c) => c.kind !== "check"),
        classes,
        commit,
        "none",
      ),
    ),
    ...((children.get(node.id) ?? []).some((c) => c.kind === "check")
      ? [
          field(
            "checks",
            "Verification",
            nodeRefs(
              (children.get(node.id) ?? []).filter((c) => c.kind === "check"),
              classes,
              commit,
              "none",
            ),
          ),
        ]
      : []),
    field("documents", "Documents", documentsField(node, commit)),
    field(
      "start",
      "Start",
      node.start === "auto"
        ? "automatic, when its dependencies are done"
        : "needs the owner's approval when ready",
    ),
    "</dl>",
    "</section>",
    "<section>",
    "<h2>Dependencies</h2>",
    "<dl>",
    field(
      "waits-on",
      "Waits on",
      nodeRefs(waitsOn, classes, commit, "nothing recorded"),
    ),
    field(
      "needed-by",
      "Needed by",
      nodeRefs(neededBy, classes, commit, "nothing recorded"),
    ),
    "</dl>",
    "</section>",
    "</div>",
    nodeActionsSection(node, state, commit.owner, commit.repo, setting),
    nodeNoticeSection(node, commit.owner, commit.repo),
    decisionsSection(node, state, commit.owner, commit.repo, failedWatches),
    tasksSection(node, state, commit, journalText, taskLivenessSettings),
    reviewRoundsSection(node, state, commit, children),
    liveWatchesSection(liveWatches),
  ].join("\n");
}

/** The node page, `GET /view/node/<node ID>`: the header, the source
 * line, and `renderNodeMain` in a `<main>` tagged with the node's id
 * (`data-node-main`), so the write routes' fragment answer can find
 * and replace it without a second request for a whole page. */
export function renderNodePage(
  state: State,
  node: Node,
  commit: PageCommit,
  projects: readonly Project[],
  committed?: string,
  failedWatches: readonly FailedWatch[] = [],
  liveWatches: readonly LiveWatch[] = [],
  setting?: MergeRule,
  journalText?: string | null,
  taskLivenessSettings?: TaskLivenessSettings,
): string {
  // The deployment wait this node's own commit matches, while it
  // stands (P5-N096 child B, criterion 2): from the same journal text
  // already read for this page, never a GitHub call of its own.
  const deploymentWaits =
    journalText != null
      ? waitsForNode(openWaitsFromJournal(journalText), node.id)
      : [];
  const body = [
    pageHeader(commit, nodePagePath(commit.owner, commit.repo, node.id), true),
    projectSelect(projects, commit),
    failedWatchesSection(failedWatches, commit, true),
    deploymentWaitsSection(
      deploymentWaits,
      commit,
      Date.parse(commit.fetchedAt),
      true,
    ),
    sourceLine(commit, commit.sha, true),
    `<main data-node-main="${escapeHtml(node.id)}">`,
    renderNodeMain(
      state,
      node,
      commit,
      committed,
      liveWatches,
      setting,
      journalText,
      failedWatches,
      taskLivenessSettings,
    ),
    "</main>",
  ].join("\n");
  return pageShell(`${node.title} (${node.id})`, body, { script: true });
}
