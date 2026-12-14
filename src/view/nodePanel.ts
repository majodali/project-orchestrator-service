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
 * showcase, when its latest task carries one (P5-N056), also carried
 * at the latest iteration itself below when that task is an execute
 * task (P5-N057, criterion 2); (4) its tasks, grouped into
 * preparation and iterations, the latest open and earlier ones
 * folded (P5-N057), replacing the former flat list — the node's own
 * pull-request check state stays in section 2 alone, never repeated
 * here (P5-N069, criterion 2); (5) its dependencies, each a link that
 * selects that node rather than navigating to it, which also
 * highlights them in the tree (item 7, X6: appScript.ts); (6) its
 * note. Sections 3 to 6 are `<details>`, folded shut; 1 and 2 are
 * plain, always open.
 *
 * Kept apart from nodePage.ts and treePage.ts (./parts.ts: "the tree,
 * node and task pages import downward and never each other"): this
 * module imports only ./actions.ts, ./html.ts, ./parts.ts and the
 * model, and repeats their small row helpers rather than import a
 * sibling page module.
 */

import {
  attentionReason,
  checkChildOf,
  childrenOf,
  classifyAll,
  latestVerifyTask,
  nodesById,
  openTaskByNode,
  verificationStatusOf,
  type NodeClass,
  type VerificationStatus,
} from "../model/check.js";
import { decisionSummaryText } from "../model/decisionSummary.js";
import {
  originsOfDecisions,
  type DecisionOrigin,
} from "../model/decisionOrigins.js";
import { offerOn, valueOf, type MergeRule } from "../model/loop.js";
import { VALUE_LEVELS } from "../model/levelScale.js";
import { nodeLeadTimeDays } from "../model/projectMeasures.js";
import { parseRunJournal } from "../model/runLedger.js";
import {
  latestFireFor,
  parseJournal,
  type ParsedJournal,
} from "../fire/ledger.js";
import {
  quietTaskBadges,
  type QuietTaskBadge,
} from "../model/quietTaskBadges.js";
import { openTaskDeadlines, type Deadline } from "../model/taskDeadline.js";
import type { TaskLivenessSettings } from "../model/taskLiveness.js";
import type {
  Decision,
  Node,
  ShowcaseEntry,
  State,
  Step,
  Task,
} from "../model/schema.js";
import {
  decisionDiscussForm,
  decisionForm,
  decisionNoticeForm,
  decisionRerunForms,
  nodeActionForms,
} from "./actions.js";
import {
  failedWatchesForNode,
  openFailedWatches,
  type FailedWatch,
} from "./mergeWatchFailures.js";
import {
  openWaitsFromJournal,
  waitsForNode,
  type DeploymentWait,
} from "./deploymentWaits.js";
import type { PageCommit } from "./html.js";
import { criteriaOf } from "../model/criteriaFromNote.js";
import { blobUrl, escapeHtml, richText } from "./html.js";
import {
  classBadge,
  deploymentWaitsSection,
  elapsedSince,
  nodeAttentionPath,
  nodeFireAgainPath,
  nodeHref,
  nodeRevertedPath,
  nodeValuePath,
  pullRequestUrl,
  taskPagePath,
  taskSessionCell,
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
  const session = task ? taskSessionCell(task.session) : "";
  return `<p data-decision-task>Asked by ${link}${session ? ` (${session})` : ""}${summary}</p>`;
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
/** The note marking a decision as being about the node's verification
 * (node P5-N100, criterion 2): a check child carries no panel of its
 * own, so its open decision shows here, on the node it verifies, with
 * this tag to say what it is about. */
function onVerificationNote(onVerification: boolean): string {
  return onVerification
    ? ` <span class="note" data-decision-on-verification>On its verification.</span>`
    : "";
}

function openDecisionRow(
  d: Decision,
  state: State,
  origin: DecisionOrigin | undefined,
  owner: string,
  repo: string,
  pullRequests: PullRequestPanelInfo[] | undefined,
  showcaseLink: ((taskId: string, path: string) => string) | undefined,
  failedWatches: readonly FailedWatch[],
  onVerification: boolean,
): string {
  const summary = decisionSummaryText(d);
  return [
    `<li id="${escapeHtml(d.id)}" data-decision="${escapeHtml(d.id)}"${onVerification ? " data-decision-on-verification" : ""}>`,
    `<span class="id">${escapeHtml(d.id)}</span> ${richSpan(summary)}${onVerificationNote(onVerification)}`,
    decisionRerunForms(d, failedWatches, owner, repo),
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
    decisionNoticeForm(d, owner, repo),
    "</details>",
    "</li>",
  ].join("\n");
}

/** One button that fires `target`'s `step` again (node P5-N100,
 * criterion 4): posts the node and the step the button is actually
 * for, no other field, to the panel node's own fire-again route —
 * `target` differs from the panel node only for a check child's own
 * `verify`. The press is journalled as the owner's (./parts.ts's
 * `VIEW_SESSION`), same as every other button this panel carries. */
function fireAgainForm(
  target: string,
  step: Step,
  panelNodeId: string,
  owner: string,
  repo: string,
): string {
  return [
    ` <form class="act" method="post" action="${escapeHtml(nodeFireAgainPath(owner, repo, panelNodeId))}" data-fire-again-form="${escapeHtml(target)}:${escapeHtml(step)}">`,
    `<input type="hidden" name="target" value="${escapeHtml(target)}">`,
    `<input type="hidden" name="step" value="${escapeHtml(step)}">`,
    `<button type="submit">Fire again</button>`,
    `</form>`,
  ].join("");
}

/** Each currently offered step's own firing (node P5-N100, criteria 3
 * and 4): the node's own offered step, and its hidden check child's
 * offered `verify` — a check node carries no panel of its own, so its
 * firing shows here, on the node whose panel it is. Nothing for a
 * step never fired, or fired with no journal to read back: there is
 * nothing to say yet. */
function firingSection(
  node: Node,
  state: State,
  byId: Map<string, Node>,
  children: Map<string, Node[]>,
  openTasks: Map<string, string[]>,
  journal: ParsedJournal | null,
  owner: string,
  repo: string,
): string {
  if (journal === null) return "";
  const targets: { id: string; label: string; step: Step }[] = [];
  const ownOffer = offerOn(node, state, byId, children, openTasks);
  if (ownOffer.offered) {
    for (const step of ownOffer.steps) {
      targets.push({ id: node.id, label: node.id, step });
    }
  }
  const check = checkChildOf(node, byId);
  if (check) {
    const checkOffer = offerOn(check, state, byId, children, openTasks);
    if (checkOffer.offered) {
      for (const step of checkOffer.steps) {
        targets.push({
          id: check.id,
          label: `${check.id} (its verification)`,
          step,
        });
      }
    }
  }
  const rows = targets
    .map((t) => {
      const fire = latestFireFor(journal, t.id, t.step);
      if (!fire) return "";
      if (fire.session) {
        return `<li data-fire-of="${escapeHtml(t.id)}" data-fire-step="${escapeHtml(t.step)}" data-fire-outcome="session">${escapeHtml(t.label)}, ${escapeHtml(t.step)}: fired at ${escapeHtml(fire.ts)}; session <a href="${escapeHtml(fire.session.url)}">${escapeHtml(fire.session.id)}</a>.</li>`;
      }
      if (fire.noSession) {
        return [
          `<li data-fire-of="${escapeHtml(t.id)}" data-fire-step="${escapeHtml(t.step)}" data-fire-outcome="no-session">`,
          `${escapeHtml(t.label)}, ${escapeHtml(t.step)}: fired at ${escapeHtml(fire.ts)}; no session started.`,
          fireAgainForm(t.id, t.step, node.id, owner, repo),
          `</li>`,
        ].join("");
      }
      return "";
    })
    .filter((r) => r !== "");
  if (rows.length === 0) return "";
  return [
    `<div data-panel-firing>`,
    `<p class="note">Firing:</p>`,
    `<ul class="plain">${rows.join("")}</ul>`,
    `</div>`,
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
  failedWatches: readonly FailedWatch[],
  children: Map<string, Node[]>,
  byId: Map<string, Node>,
  openTasks: Map<string, string[]>,
  journal: ParsedJournal | null,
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
  // A check child's own open decision is attributed to the node it
  // verifies, the same way the tree's decision count already does
  // (../view/treePage.ts's `openDecisionsByNode`): a check node is
  // hidden from the tree and carries no panel of its own the owner
  // would find by clicking, so without this its open decision would
  // need the owner with no way to reach it (node P5-N088).
  const checkIds = (children.get(node.id) ?? [])
    .filter((c) => c.kind === "check")
    .map((c) => c.id);
  const open = state.decisions.filter(
    (d) =>
      d.chosen === null &&
      (d.node === node.id || (d.node !== null && checkIds.includes(d.node))),
  );
  const decisionsHtml =
    open.length > 0
      ? `<p class="note">Open decisions:</p><ul class="plain" data-panel-decisions>${open
          .map((d) =>
            openDecisionRow(
              d,
              state,
              origins.get(d.id),
              owner,
              repo,
              pullRequests,
              showcaseLink,
              failedWatches,
              d.node !== node.id && checkIds.includes(d.node ?? ""),
            ),
          )
          .join("")}</ul>`
      : "";
  const firingHtml = firingSection(
    node,
    state,
    byId,
    children,
    openTasks,
    journal,
    owner,
    repo,
  );
  const nothing =
    hold === "" &&
    actions === "" &&
    attention === "" &&
    decisionsHtml === "" &&
    firingHtml === "";
  return [
    "<section data-panel-needs>",
    "<h2>What this needs from you</h2>",
    nothing ? '<p class="note" data-empty>Nothing needs you here.</p>' : "",
    hold,
    actions,
    attention,
    decisionsHtml,
    firingHtml,
    "</section>",
  ].join("\n");
}

/** One already-answered decision (node P5-N088, criterion 1): the
 * full question, not the cut summary `openDecisionRow` shows for an
 * open one, so the search box's own text match still finds it inside
 * this folded section without having to open anything further. No
 * form: a decision already answered is not the owner's to act on
 * (`needsSection`'s own reasoning above), so this is a record, not a
 * need. */
function closedDecisionRow(d: Decision, onVerification: boolean): string {
  const answer =
    d.chosen !== null
      ? ` <span class="note">${richSpan(d.chosen)}${d.decided ? ` (${escapeHtml(d.decided)})` : ""}</span>`
      : "";
  return `<li id="${escapeHtml(d.id)}" data-decision="${escapeHtml(d.id)}"${onVerification ? " data-decision-on-verification" : ""}><span class="id">${escapeHtml(d.id)}</span> ${richSpan(d.question)}${answer}${onVerificationNote(onVerification)}</li>`;
}

/** Closed decisions on this node or its check child, folded shut: the
 * search box (node P5-N088, criterion 1) finds a decision "open or
 * closed" by id or text, and this is where a closed one is "in sight"
 * once its row is chosen — nowhere in the panel showed one before. */
function closedDecisionsSection(
  node: Node,
  state: State,
  children: Map<string, Node[]>,
): string {
  const checkIds = (children.get(node.id) ?? [])
    .filter((c) => c.kind === "check")
    .map((c) => c.id);
  const closed = state.decisions.filter(
    (d) =>
      d.chosen !== null &&
      (d.node === node.id || (d.node !== null && checkIds.includes(d.node))),
  );
  if (closed.length === 0) return "";
  return [
    "<details data-panel-decisions-closed>",
    `<summary>Closed decisions (${closed.length})</summary>`,
    `<ul class="plain">${closed
      .map((d) =>
        closedDecisionRow(
          d,
          d.node !== node.id && checkIds.includes(d.node ?? ""),
        ),
      )
      .join("")}</ul>`,
    "</details>",
  ].join("\n");
}

/** The whole node's one met-or-not judgement, in the plain words node
 * P5-N100 (criterion 1) wants: `verificationStatusOf`'s own status,
 * paired with its check child's latest verify task — when there is
 * one — for the link and the summary "failed" and "passed" show. */
interface VerifyJudgement {
  status: VerificationStatus;
  taskId: string | null;
  summary: string | null;
  session: string | null;
}

function verifyJudgementOf(
  node: Node,
  state: State,
  byId: Map<string, Node>,
  openTasks: Map<string, string[]>,
): VerifyJudgement | null {
  const check = checkChildOf(node, byId);
  if (!check) return null;
  const status = verificationStatusOf(node, state, byId, openTasks)!;
  const latest = latestVerifyTask(check, state);
  return {
    status,
    taskId: latest?.id ?? null,
    summary: latest?.summary ?? null,
    session: latest?.session ?? null,
  };
}

/** One criterion's status (docs/specs/p5-n092-criterion-status.md,
 * The status column; node P5-N127, child B): the last verify task's
 * verdict on that id, when it carries one, or undefined — a row with
 * none, or whose id the verified node's current `criteria` no longer
 * names (the specification, The status column). */
function verdictFor(
  verdicts:
    readonly { id: string; verdict: string; text?: string }[] | undefined,
  currentIds: ReadonlySet<string>,
  id: string,
): { verdict: string; text?: string } | undefined {
  if (!currentIds.has(id)) return undefined;
  return verdicts?.find((v) => v.id === id);
}

const VERDICT_WORD: Readonly<Record<string, string>> = {
  met: "met",
  "not-met": "not met",
  "not-assessed": "not assessed",
};

/** One criterion's test result (docs/specs/
 * p5-n128-test-result-on-a-criterion.md, The column): the last verify
 * task's recorded result for the test that criterion named at the
 * time, when it carries one, or undefined — the same guard
 * `verdictFor` applies, against a row whose id the verified node's
 * current `criteria` no longer names. */
function testResultFor(
  testResults:
    | readonly {
        id: string;
        test: string;
        result: string;
        ranAt?: string;
        runUrl?: string;
      }[]
    | undefined,
  currentIds: ReadonlySet<string>,
  id: string,
): { result: string; ranAt?: string; runUrl?: string } | undefined {
  if (!currentIds.has(id)) return undefined;
  return testResults?.find((t) => t.id === id);
}

const TEST_RESULT_WORD: Readonly<Record<string, string>> = {
  passed: "passed",
  failed: "failed",
  skipped: "skipped",
  "not-found": "not found",
};

/** One row of the criteria table (node P5-N091, "The table"), from
 * either source the table reads (node P5-N126, child A): the field's
 * own entries, or a note's items mapped to the same `id`/`text`
 * shape. The text cell wraps anywhere so a criterion with no spaces
 * in it (the longest today is 560 characters, on P2-N218) cannot
 * push the page sideways. The status cell, from the last verify
 * task's verdict on this id (node P5-N127, child B), wraps the same
 * way; a row with a verdict carries `data-criterion-verdict`, a row
 * with none shows an empty cell. */
function criterionRow(
  c: { id: string; text: string },
  verdict: { verdict: string; text?: string } | undefined,
  testResult: { result: string; ranAt?: string; runUrl?: string } | undefined,
  taskLink: string,
): string {
  const verdictAttr =
    verdict !== undefined
      ? ` data-criterion-verdict="${escapeHtml(verdict.verdict)}"`
      : "";
  const testResultAttr =
    testResult !== undefined
      ? ` data-criterion-test-result="${escapeHtml(testResult.result)}"`
      : "";
  const verdictText =
    verdict === undefined
      ? ""
      : `${escapeHtml(VERDICT_WORD[verdict.verdict] ?? verdict.verdict)}${verdict.text ? ` — ${richText(verdict.text)}` : ""}`;
  const testResultText =
    testResult === undefined
      ? ""
      : `${verdict === undefined ? "" : ", "}test ${escapeHtml(TEST_RESULT_WORD[testResult.result] ?? testResult.result)}${testResult.ranAt ? ` at ${escapeHtml(testResult.ranAt)}` : ""}`;
  const statusCell =
    verdict === undefined && testResult === undefined
      ? "<td></td>"
      : `<td>${verdictText}${testResultText} (${taskLink})</td>`;
  return `<tr data-criterion="${escapeHtml(c.id)}"${verdictAttr}${testResultAttr}><td>${escapeHtml(c.id)}</td><td>${richText(c.text)}</td>${statusCell}</tr>`;
}

/** The criteria table (node P5-N091, "The table"; node P5-N127, child
 * B; docs/specs/p5-n128-test-result-on-a-criterion.md, The column):
 * three columns, `#`, `Criterion` and `Status`, the last from the
 * verified node's check child's last verify task — its verdict, and,
 * where the criterion names a test with a recorded result, that
 * result and the time it ran, beside it. */
function criteriaTable(
  items: readonly { id: string; text: string }[],
  verdicts:
    readonly { id: string; verdict: string; text?: string }[] | undefined,
  testResults:
    | readonly {
        id: string;
        test: string;
        result: string;
        ranAt?: string;
        runUrl?: string;
      }[]
    | undefined,
  currentIds: ReadonlySet<string>,
  taskLink: string,
): string {
  return [
    '<div class="table-wrap"><table class="criteria" data-criteria-table>',
    "<thead><tr><th>#</th><th>Criterion</th><th>Status</th></tr></thead>",
    `<tbody>${items
      .map((c) =>
        criterionRow(
          c,
          verdictFor(verdicts, currentIds, c.id),
          testResultFor(testResults, currentIds, c.id),
          taskLink,
        ),
      )
      .join("")}</tbody>`,
    "</table></div>",
  ].join("");
}

/** The document's link line (node P5-N091, Section 2, branch by
 * branch): shown alone when no list is answered and the node names a
 * document, and after the table when a list is answered and the node
 * also names one (P4-N059 and P2-N218 are the two such nodes today). */
function documentLine(
  node: Node,
  commit: PageCommit,
): { label: string; path: string; html: string } | null {
  const source = node.docs.plan
    ? { label: "plan", path: node.docs.plan }
    : node.docs.spec
      ? { label: "spec", path: node.docs.spec }
      : null;
  if (!source) return null;
  return {
    ...source,
    html: `<p><a data-document="${escapeHtml(source.label)}" href="${escapeHtml(blobUrl(commit, commit.sha, source.path))}" target="_blank" rel="noopener">${escapeHtml(source.label)}: ${escapeHtml(source.path)}</a></p>`,
  };
}

/** Section 2's criteria part: a node whose `criteria` field is
 * present and non-empty shows the table built from it,
 * `data-criteria-source="field"` (node P5-N126, child A), above node
 * P5-N091's four branches ("Section 2, branch by branch"), kept
 * unchanged for a node with no field: `data-criteria-source` keeps
 * its `note`, `document` and `none` values so the assertions from
 * before this node stand; where no list is answered,
 * `data-criteria-reason` carries the reason the rule gave
 * (../model/criteriaFromNote.ts), the fact the next chunk's status
 * needs, recorded rather than announced at the owner. */
function criteriaPart(
  node: Node,
  commit: PageCommit,
  verdicts:
    readonly { id: string; verdict: string; text?: string }[] | undefined,
  testResults:
    | readonly {
        id: string;
        test: string;
        result: string;
        ranAt?: string;
        runUrl?: string;
      }[]
    | undefined,
  taskLink: string,
): string {
  const document = documentLine(node, commit);
  const currentIds = new Set((node.criteria ?? []).map((c) => c.id));
  if (node.criteria !== undefined && node.criteria.length > 0) {
    const table = criteriaTable(
      node.criteria,
      verdicts,
      testResults,
      currentIds,
      taskLink,
    );
    return `<div data-criteria-source="field">${table}${document ? document.html : ""}</div>`;
  }
  const result = criteriaOf(node.note);
  if (result.kind === "list") {
    // A note item has no `test`, so a table read from a note shows no
    // result (The column); `testResults` is not passed through here.
    const table = criteriaTable(
      result.items.map((i) => ({ id: i.number, text: i.text })),
      verdicts,
      undefined,
      currentIds,
      taskLink,
    );
    return `<div data-criteria-source="note">${table}${document ? document.html : ""}</div>`;
  }
  if (document) {
    return `<div data-criteria-source="document" data-criteria-reason="${escapeHtml(result.reason)}">${document.html}</div>`;
  }
  if (node.note) {
    return `<div data-criteria-source="note" data-criteria-reason="${escapeHtml(result.reason)}"><p class="note">From the note, read as free text and never ticked:</p><p class="pre" data-criteria-text>${richText(node.note)}</p></div>`;
  }
  return `<div data-criteria-source="none" data-criteria-reason="${escapeHtml(result.reason)}"><p class="note">No criteria recorded.</p></div>`;
}

/** Section 2: the outcome, and the criteria — a table read from the
 * note by one stated rule (./criteria.ts), or, where it answers none,
 * the text where they live instead: a linked document, or the note
 * itself, read but never parsed, as "Which criteria are met, today
 * and later" (P5-N003's specification) requires. Also the node's
 * pull-request check state (P5-N036) and, since no field records a
 * met count yet, the check child's one verify judgement (P5-N069,
 * criterion 2). */
function criteriaSection(
  node: Node,
  state: State,
  children: Map<string, Node[]>,
  byId: Map<string, Node>,
  openTasks: Map<string, string[]>,
  commit: PageCommit,
  pullRequests: PullRequestPanelInfo[] | undefined,
): string {
  // A task link with its own session, when there is one, the same
  // way every other task reference on this panel shows it (node
  // P5-N089).
  const judgementTaskLink = (taskId: string, session: string | null) => {
    const sessionCell = taskSessionCell(session);
    return `<a href="${escapeHtml(taskPagePath(commit.owner, commit.repo, taskId))}">${escapeHtml(taskId)}</a>${sessionCell ? ` (${sessionCell})` : ""}`;
  };
  // The status column's own source (node P5-N127, child B): the last
  // verify task on the node's check child, not the whole-node
  // judgement above, which stays as it is. The same check child the
  // search box's anchor below uses, found once here.
  const check = (children.get(node.id) ?? []).find((c) => c.kind === "check");
  const latestVerify = check ? latestVerifyTask(check, state) : null;
  const criteria = criteriaPart(
    node,
    commit,
    latestVerify?.verdicts,
    latestVerify?.testResults,
    latestVerify
      ? judgementTaskLink(latestVerify.id, latestVerify.session)
      : "",
  );
  const judgement = verifyJudgementOf(node, state, byId, openTasks);
  // The four plain words node P5-N100 (criterion 1) wants, each with
  // the `data-verify-status` the browser check (criterion 6) and the
  // tree row (../view/treePage.ts) share the same attribute name for.
  const judgementHtml =
    judgement === null
      ? `<p class="note" data-verify-status="none">Not yet verified.</p>`
      : judgement.status === "waiting"
        ? `<p class="note" data-verify-status="waiting">Waiting for a reviewer.</p>`
        : judgement.status === "reviewing"
          ? `<p class="note" data-verify-status="reviewing">Being reviewed${judgement.taskId ? ` (${judgementTaskLink(judgement.taskId, judgement.session)})` : ""}.</p>`
          : judgement.status === "failed"
            ? `<p class="error" data-verify-status="failed">Failed: one or more criteria were not met (${judgementTaskLink(judgement.taskId!, judgement.session)}).</p><p class="pre" data-verify-summary>${richText(judgement.summary ?? "")}</p>`
            : `<p data-verify-status="passed">Passed: every criterion was met (${judgementTaskLink(judgement.taskId!, judgement.session)}).</p>`;
  // The search box's own anchor for a check node's id (node P5-N088,
  // criterion 3): searching it finds this node, and this is the
  // verification "in sight" once chosen — the check node itself has no
  // row of its own to carry the id when it is hidden.
  const judgementSection = check
    ? `<div data-verify-of="${escapeHtml(check.id)}">${judgementHtml}</div>`
    : judgementHtml;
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
    judgementSection,
    "</section>",
  ].join("\n");
}

/** The owner's one-click rating of what a node delivered, offered
 * only while it is `verifying` or `done` (P5-N121, criterion 6). */
function valueRatingForm(node: Node, owner: string, repo: string): string {
  if (node.stage !== "verifying" && node.stage !== "done") return "";
  return [
    `<form class="act" method="post" action="${escapeHtml(nodeValuePath(owner, repo, node.id))}" data-value-form>`,
    `<label>Rate delivered value: <select name="level" required>`,
    `<option value="" disabled selected>Choose a level</option>`,
    VALUE_LEVELS.map(
      (row) =>
        `<option value="${row.level}">${row.level} — ${escapeHtml(row.meaning)}</option>`,
    ).join(""),
    `</select></label>`,
    `<button type="submit">Record</button>`,
    "</form>",
  ].join("");
}

/** Section 2b: the node's own complexity, the value it delivered —
 * its own or inherited — and its lead time once it is done (P5-N121,
 * criterion 13), with the owner's one-click rating control. */
function complexityValueSection(
  node: Node,
  byId: Map<string, Node>,
  owner: string,
  repo: string,
): string {
  const complexityHtml = node.complexity
    ? `<p data-complexity>Complexity: level ${node.complexity.level} (${escapeHtml(node.complexity.basis)}).</p>`
    : `<p class="note" data-complexity>No complexity recorded.</p>`;
  const reading = valueOf(node, byId);
  const valueHtml = reading
    ? `<p data-value data-value-source="${reading.source}">Value: level ${reading.level} (${escapeHtml(reading.basis)})${
        reading.source === "inherited"
          ? `, inherited from ${escapeHtml(reading.ancestor!)}`
          : ""
      }.</p>`
    : `<p class="note" data-value data-value-source="none">No value recorded.</p>`;
  const leadDays = nodeLeadTimeDays(node);
  const leadHtml =
    leadDays !== null
      ? `<p data-lead-time>Lead time: ${Number.isInteger(leadDays) ? leadDays : leadDays.toFixed(1)} day(s).</p>`
      : "";
  return [
    "<section data-panel-complexity-value>",
    "<h2>Complexity and value</h2>",
    complexityHtml,
    valueHtml,
    leadHtml,
    valueRatingForm(node, owner, repo),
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

/** The detail row under an open task's own row in a tasks table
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

function taskRow(
  t: Task,
  owner: string,
  repo: string,
  quiet?: QuietTaskBadge,
): string {
  const pr = t.pr ? pullRequestUrl(t.pr) : null;
  const prCell = t.pr
    ? pr
      ? `<a href="${escapeHtml(pr)}" target="_blank" rel="noopener">${escapeHtml(t.pr)}</a>`
      : escapeHtml(t.pr)
    : "";
  return [
    `<tr data-task="${escapeHtml(t.id)}"${quiet ? ` data-quiet="${quiet.minutesQuiet}"` : ""}>`,
    `<td><a href="${escapeHtml(taskPagePath(owner, repo, t.id))}">${escapeHtml(t.id)}</a></td>`,
    `<td>${escapeHtml(t.step)}</td>`,
    `<td>${escapeHtml(t.status)}${quietBadge(quiet)}</td>`,
    `<td>${escapeHtml(t.model ?? "")}</td>`,
    `<td>${prCell}</td>`,
    `<td data-session>${taskSessionCell(t.session)}</td>`,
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
  const session = taskSessionCell(it.execute.session);
  return [
    `<li data-iteration-number="${it.number}">`,
    `<a href="${escapeHtml(taskPagePath(owner, repo, it.execute.id))}">${it.number}</a>`,
    `: ${escapeHtml(iterationResultLabel(it, node))}`,
    date ? ` — ${escapeHtml(date)}` : "",
    session ? ` (${session})` : "",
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
 * summary and pull request with its check state, the verification's
 * result and summary, any decision either half raised, and the
 * execute task's own showcase, now that its node (P5-N056) has
 * merged. The pull request row is the same one the outcome-and-
 * criteria section uses for the node's own pull requests (P5-N036),
 * matched here to this iteration's own execute task by ref — not a
 * duplicate of that section: this one names the specific iteration's
 * pull request, that one the node's current ones, and they usually
 * coincide only for the latest iteration. */
function latestIterationHtml(
  it: Iteration,
  node: Node,
  state: State,
  journalText: string | null,
  showcaseLink: ((taskId: string, path: string) => string) | undefined,
  owner: string,
  repo: string,
  commit: PageCommit,
  pullRequests: PullRequestPanelInfo[] | undefined,
  quiet: Map<string, QuietTaskBadge>,
  deadlines: Map<string, Deadline>,
): string {
  const open = openHalfOf(it, node, commit.fetchedAt);
  const openQuiet =
    open?.half === "execute" ? quiet.get(it.execute.id) : undefined;
  const progressHtml = open
    ? `<p class="note" data-iteration-open="${escapeHtml(open.half)}"${openQuiet ? ` data-quiet="${openQuiet.minutesQuiet}"` : ""}>${escapeHtml(open.half)} open, for ${escapeHtml(elapsedSince(open.since, commit.fetchedAt))}.${quietBadge(openQuiet)}</p>`
    : "";
  const openDeadline =
    open?.half === "execute" ? deadlines.get(it.execute.id) : undefined;
  const deadlineHtml = openDeadline
    ? `<p class="note pre" data-task-deadline data-deadline-at="${escapeHtml(openDeadline.at)}" data-deadline-from="${escapeHtml(openDeadline.from)}">${taskDeadlineFacts(it.execute, openDeadline, commit.fetchedAt)}</p>`
    : "";
  const prInfo = pullRequests?.find((p) => p.ref === it.execute.pr);
  const pullRequestHtml = prInfo
    ? `<ul class="plain" data-iteration-pull-request>${pullRequestRow(prInfo)}</ul>`
    : it.execute.pr
      ? `<p class="note" data-iteration-pull-request-ref>${escapeHtml(it.execute.pr)}</p>`
      : "";
  const verifySession = it.verify ? taskSessionCell(it.verify.session) : "";
  const verifyHtml = it.verify
    ? [
        `<p data-iteration-verify="${it.verify.status === "closed" ? "met" : it.verify.status === "blocked" ? "unmet" : escapeHtml(it.verify.status)}">`,
        `Verification ${it.verify.status === "closed" ? "found every criterion met" : it.verify.status === "blocked" ? "found one or more criteria unmet" : escapeHtml(it.verify.status)} `,
        `(<a href="${escapeHtml(taskPagePath(owner, repo, it.verify.id))}">${escapeHtml(it.verify.id)}</a>${verifySession ? `, ${verifySession}` : ""}).</p>`,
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
  const entries = it.execute.showcase ?? [];
  const showcaseHtml =
    showcaseLink && entries.length > 0
      ? [
          `<p class="note">Showcase, from ${escapeHtml(it.execute.id)}:</p>`,
          showcaseList(it.execute.id, entries, showcaseLink),
        ].join("")
      : "";
  const executeSession = taskSessionCell(it.execute.session);
  return [
    `<div data-iteration-latest data-iteration-number="${it.number}">`,
    `<p data-iteration-task>Iteration ${it.number}: <a href="${escapeHtml(taskPagePath(owner, repo, it.execute.id))}">${escapeHtml(it.execute.id)}</a>${executeSession ? ` (${executeSession})` : ""}</p>`,
    it.execute.summary
      ? `<p class="pre" data-iteration-summary>${richText(it.execute.summary)}</p>`
      : "",
    pullRequestHtml,
    progressHtml,
    deadlineHtml,
    verifyHtml,
    iterationDecisionsHtml(decisions),
    showcaseHtml,
    "</div>",
  ].join("\n");
}

function prepSection(
  prep: Task[],
  owner: string,
  repo: string,
  quiet: Map<string, QuietTaskBadge>,
  deadlines: Map<string, Deadline>,
  nowIso: string,
): string {
  if (prep.length === 0) return "";
  return [
    "<div data-panel-preparation>",
    "<h3>Preparation</h3>",
    '<div class="table-wrap"><table class="tasks">',
    "<thead><tr><th>Task</th><th>Step</th><th>Status</th><th>Model</th><th>Pull request</th><th>Session</th><th>Summary</th></tr></thead>",
    "<tbody>",
    ...prep.flatMap((t) => [
      taskRow(t, owner, repo, quiet.get(t.id)),
      taskDeadlineRow(t, deadlines.get(t.id), nowIso, 7),
    ]),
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
  journalText: string | null,
  showcaseLink: ((taskId: string, path: string) => string) | undefined,
  owner: string,
  repo: string,
  commit: PageCommit,
  pullRequests: PullRequestPanelInfo[] | undefined,
  quiet: Map<string, QuietTaskBadge>,
  deadlines: Map<string, Deadline>,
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
      journalText,
      showcaseLink,
      owner,
      repo,
      commit,
      pullRequests,
      quiet,
      deadlines,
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

/** A pull request's status, mergeability and checks (P5-N036,
 * criterion 1): open, merged or closed; whether it can be merged and,
 * when not, why in words; and its checks. A pull request GitHub could
 * not be read for shows "could not be read" instead, and never breaks
 * the panel (criterion 3). Shown in the outcome-and-criteria section
 * for the node's pull requests, with `revertedCtx`, and again, without
 * it, for the latest iteration's own pull request (P5-N057, criterion
 * 2) — not a duplicate of the former: that section names the node's
 * current pull requests, this one the specific iteration's. */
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
    ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(info.ref)}</a>`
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

/** Section 4, replacing the former flat task list (P5-N057, criterion
 * 4) in the Tasks section's place of the redesigned panel (P5-N050):
 * preparation, then every iteration, the latest open and earlier
 * ones folded. */
function tasksSection(
  node: Node,
  state: State,
  children: Map<string, Node[]>,
  journalText: string | null,
  showcaseLink: ((taskId: string, path: string) => string) | undefined,
  owner: string,
  repo: string,
  commit: PageCommit,
  pullRequests: PullRequestPanelInfo[] | undefined,
  taskLivenessSettings: TaskLivenessSettings | undefined,
): string {
  const { prep, iterations } = iterationsOf(node, state, children);
  const own = state.tasks.filter((t) => t.node === node.id);
  const quiet = quietTaskBadges(journalText, own);
  const deadlines = taskLivenessSettings
    ? openTaskDeadlines(own, node, journalText, taskLivenessSettings)
    : new Map<string, Deadline>();
  const body =
    prep.length === 0 && iterations.length === 0
      ? '<p class="note" data-empty>No task has run on this node.</p>'
      : [
          prepSection(prep, owner, repo, quiet, deadlines, commit.fetchedAt),
          iterationsHtml(
            iterations,
            node,
            state,
            journalText,
            showcaseLink,
            owner,
            repo,
            commit,
            pullRequests,
            quiet,
            deadlines,
          ),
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
 * `showcaseLink` is unavailable. Repeated at the latest iteration
 * itself, below, when that latest task is an execute task (P5-N057,
 * criterion 2): the two coincide whenever the node's latest task is
 * its latest iteration's own, the usual case. */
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
 * the journal itself carries none for. The same `journalText` also
 * answers each open task's quiet badge, if any (P2-N211, criterion
 * 3; src/model/quietTaskBadges.ts). */
export function renderNodePanel(
  state: State,
  node: Node,
  commit: PageCommit,
  pullRequests?: PullRequestPanelInfo[],
  journalText?: string | null,
  showcaseLink?: (taskId: string, path: string) => string,
  setting?: MergeRule,
  taskLivenessSettings?: TaskLivenessSettings,
): string {
  const byId = nodesById(state);
  const classes = classifyAll(state);
  const children = childrenOf(state);
  const openTasks = openTaskByNode(state);
  const journal = journalText != null ? parseJournal(journalText) : null;
  const cls = classes.get(node.id)!;
  const origins =
    journalText != null
      ? originsOfDecisions(journalText, state.decisions)
      : new Map<string, DecisionOrigin>();
  const hasRunStarted =
    node.budget !== undefined && journalText != null
      ? parseRunJournal(journalText).runStarted.some((r) => r.node === node.id)
      : false;
  const failedWatches =
    journalText != null
      ? failedWatchesForNode(
          openFailedWatches(journalText, state.decisions),
          node.id,
        )
      : [];
  // The deployment wait this node's own commit matches, while it
  // stands (P5-N096 child B, criterion 2): from the same journal text
  // already read for this panel, never a GitHub call of its own.
  const nodeDeploymentWaits =
    journalText != null
      ? waitsForNode(openWaitsFromJournal(journalText), node.id)
      : [];
  return [
    `<div class="panel" data-node-panel-content data-node-panel-for="${escapeHtml(node.id)}">`,
    panelHeader(node, cls, commit),
    deploymentWaitsSection(
      nodeDeploymentWaits,
      commit,
      Date.parse(commit.fetchedAt),
      false,
    ),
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
      failedWatches,
      children,
      byId,
      openTasks,
      journal,
      setting,
    ),
    closedDecisionsSection(node, state, children),
    criteriaSection(
      node,
      state,
      children,
      byId,
      openTasks,
      commit,
      pullRequests,
    ),
    complexityValueSection(node, byId, commit.owner, commit.repo),
    showcaseSection(node, state, showcaseLink),
    tasksSection(
      node,
      state,
      children,
      journalText ?? null,
      showcaseLink,
      commit.owner,
      commit.repo,
      commit,
      pullRequests,
      taskLivenessSettings,
    ),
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
export function renderOwnerQueue(
  state: State,
  deploymentWaits: readonly DeploymentWait[] = [],
): string {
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

  // One row per wait, naming and linking the node a `merge-watch` line
  // matches its head commit to, open or closed; a plain row, not a
  // node link, where none matches (P5-N096 child B, criteria 1 and 2).
  const deploymentRows = deploymentWaits.map((w) => {
    const matched = w.node !== null ? byId.get(w.node) : undefined;
    if (matched !== undefined) {
      return nodeSelectLink(matched, classes.get(matched.id)!);
    }
    return `<li><span class="note">${escapeHtml(w.repository)} workflow ${escapeHtml(w.workflow)}, environment ${escapeHtml(w.environment)}</span></li>`;
  });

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
    group(
      "Deployments waiting for your approval",
      "deployments",
      deploymentRows,
    ),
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
