/**
 * The view's forms (the rebuild plan, milestone 4): the signed-in
 * owner closes an open decision where it is shown and acts on a
 * node's lifecycle with one click. Each form posts to a `/view` route
 * that commits through the store (src/view/routes.ts); no script runs
 * on the page, so every form is plain HTML. The page a form submits
 * from carries a `ref` only for reading: a write always lands on the
 * default branch's head.
 */

import {
  NODE_ACTION_LABELS,
  nodeActions,
  type NodeAction,
} from "../model/mutations.js";
import {
  describeUnavailable,
  offerOn,
  pullRequestsOf,
  type MergeRule,
  type Offer,
} from "../model/loop.js";
import { IMPROVEMENT_TEXT_MAX_CHARS } from "../model/schema.js";
import type { Decision, Node, State } from "../model/schema.js";
import { runIdsOf, type FailedWatch } from "./mergeWatchFailures.js";
import {
  commitUrl,
  escapeHtml,
  richText,
  type RepoCoordinates,
} from "./html.js";
import {
  projectPath,
  rerunFailedRunForms,
  type PullRequestPanelInfo,
} from "./parts.js";

/** The value of the `chosen` radio that takes the answer from the
 * `other` text field. */
export const OTHER_ANSWER = "__other__";

export function decisionClosePath(
  owner: string,
  repo: string,
  id: string,
): string {
  return `${projectPath(owner, repo)}/decision/${encodeURIComponent(id)}/close`;
}

export function nodeActionPath(
  owner: string,
  repo: string,
  id: string,
): string {
  return `${projectPath(owner, repo)}/node/${encodeURIComponent(id)}/action`;
}

export function decisionDiscussPath(
  owner: string,
  repo: string,
  id: string,
): string {
  return `${projectPath(owner, repo)}/decision/${encodeURIComponent(id)}/discuss`;
}

/** The rerun button(s) for the one open decision a merge watch's
 * failure opened (P2-N080), found by `d.id` among `failedWatches` —
 * nothing for a decision no watch names, one already closed, or a
 * watch whose failing checks name no run id. */
export function decisionRerunForms(
  d: Decision,
  failedWatches: readonly FailedWatch[],
  owner: string,
  repo: string,
): string {
  if (d.chosen !== null) return "";
  const watch = failedWatches.find((w) => w.decision === d.id);
  if (!watch) return "";
  const runIds = runIdsOf(watch);
  if (runIds.length === 0) return "";
  return rerunFailedRunForms(owner, repo, watch.node, runIds, watch.repository);
}

/**
 * "Discuss with the assistant" (P5-N051, criterion 3): posts, with no
 * other field, to the decision's own discuss route — never one of the
 * answer radios, so pressing it names no `chosen` and settles
 * nothing. The server names whether it actually posted (no mailbox
 * registered, or a repeat within ten minutes, both say so instead),
 * and the script shows that answer beside this form.
 */
export function decisionDiscussForm(
  d: Decision,
  owner: string,
  repo: string,
): string {
  if (d.chosen !== null) return "";
  return [
    `<form class="discuss" method="post" action="${decisionDiscussPath(owner, repo, d.id)}" data-decision-discuss="${escapeHtml(d.id)}">`,
    `<button type="submit">Discuss with the assistant</button>`,
    "</form>",
  ].join("");
}

function radio(
  name: string,
  value: string,
  label: string,
  checked: boolean,
): string {
  return `<label class="choice"><input type="radio" name="${name}" value="${escapeHtml(value)}"${checked ? " checked" : ""}> ${label}</label>`;
}

/**
 * The form that closes an open decision: one radio per option, the
 * default marked and preselected, another answer as free text, a
 * one-line note, and the standing flag.
 */
export function decisionForm(d: Decision, owner: string, repo: string): string {
  if (d.chosen !== null) return "";
  const choices: string[] = [];
  const options = [...d.options];
  if (d.default !== null && !options.includes(d.default))
    options.unshift(d.default);
  let preselected = false;
  for (const option of options) {
    const isDefault = option === d.default;
    choices.push(
      radio(
        "chosen",
        option,
        `<span class="pre">${richText(option)}</span>${isDefault ? ' <span class="note">(the default)</span>' : ""}`,
        isDefault,
      ),
    );
    if (isDefault) preselected = true;
  }
  choices.push(
    radio(
      "chosen",
      OTHER_ANSWER,
      `another answer: <input type="text" name="other" size="40" maxlength="500" aria-label="Another answer">`,
      !preselected,
    ),
  );
  return [
    `<form class="decide" method="post" action="${decisionClosePath(owner, repo, d.id)}" data-decision-form="${escapeHtml(d.id)}">`,
    `<div class="choices">${choices.join("")}</div>`,
    `<p><input type="text" name="note" size="60" maxlength="500" placeholder="A one-line note, optional" aria-label="Note"></p>`,
    `<p><label class="choice"><input type="checkbox" name="standing" value="yes"> Standing: decides the same question again without asking</label></p>`,
    `<p><button type="submit">Close ${escapeHtml(d.id)}</button></p>`,
    "</form>",
  ].join("\n");
}

/** A node as `lift-hold` or `approve-start` would leave it: the hold
 * lifted, or the start approved, with everything else as it stands.
 * What the action actually changes next is read off the result with
 * `offerOn`, the same function the loop itself takes its offer from
 * (section 2: "which node moves, to which stage"). */
function offerAfter(node: Node, state: State, patch: Partial<Node>): Offer {
  const patched: Node = { ...node, ...patch };
  const nodes = state.nodes.map((n) => (n.id === node.id ? patched : n));
  return offerOn(patched, { ...state, nodes });
}

function offerSentence(offer: Offer): string {
  return offer.offered
    ? `offers ${offer.steps.join(" or ")} to the ${offer.role} next, starting without you`
    : describeUnavailable(offer.why);
}

/** Words added to the `accept-review` sentence when `pullRequests`
 * (the node's own, read for the panel, P5-N036) names one that cannot
 * be merged yet or could not be read — before the owner presses the
 * button, never only after (criterion 2). Empty when every one of
 * `refs` is clean, or `pullRequests` was not read for this render. */
function mergeBlockers(
  refs: readonly string[],
  pullRequests: readonly PullRequestPanelInfo[] | undefined,
): string {
  if (!pullRequests) return "";
  const byRef = new Map(pullRequests.map((p) => [p.ref, p]));
  const parts: string[] = [];
  for (const ref of refs) {
    const info = byRef.get(ref);
    if (!info) continue;
    if (info.reason !== null) {
      parts.push(`${ref}'s state could not be read: ${info.reason}`);
    } else if (info.blockedWhy !== null) {
      parts.push(`${ref} cannot be merged yet: ${info.blockedWhy}`);
    }
  }
  return parts.length > 0 ? ` ${parts.join(" ")}` : "";
}

/** The sentence beside an action button, naming what the click changes
 * (section 2, every action button says what it does). `pullRequests`
 * is the node's own, read for the panel (P5-N036); undefined where it
 * was not read, such as the full node page, which adds no GitHub read
 * of its own. */
export function nodeActionSentence(
  action: NodeAction,
  node: Node,
  state: State,
  pullRequests?: readonly PullRequestPanelInfo[],
): string {
  switch (action) {
    case "approve-start":
      return `${node.id} then ${offerSentence(offerAfter(node, state, { start: "auto" }))}.`;
    case "lift-hold":
      return `${node.id} then ${offerSentence(offerAfter(node, state, { hold: null }))}.`;
    case "accept-review": {
      const prs = pullRequestsOf(state, node.id);
      const merged =
        prs.length === 0
          ? "it carries no pull request to merge"
          : prs.length === 1
            ? `pull request ${prs[0]} is merged`
            : `its ${prs.length} pull requests are merged`;
      return `${node.id} becomes done, and ${merged}.${mergeBlockers(prs, pullRequests)}`;
    }
  }
}

/** The one-click lifecycle actions open on a node, each with an
 * optional one-line note and the sentence that says what it changes;
 * the empty string when none is open. Shared by the node page
 * (./nodePage.ts) and the node panel (./nodePanel.ts), so the sentence
 * shows on every page that offers the action. */
export function nodeActionForms(
  node: Node,
  state: State,
  owner: string,
  repo: string,
  pullRequests?: readonly PullRequestPanelInfo[],
  setting?: MergeRule,
): string {
  const actions = nodeActions(node, state, setting);
  if (actions.length === 0) return "";
  return actions
    .map((action: NodeAction) =>
      [
        `<form class="act" method="post" action="${nodeActionPath(owner, repo, node.id)}" data-node-action="${action}">`,
        `<input type="hidden" name="action" value="${action}">`,
        `<input type="text" name="note" size="40" maxlength="500" placeholder="A one-line note, optional" aria-label="Note">`,
        `<button type="submit">${escapeHtml(NODE_ACTION_LABELS[action])}</button>`,
        `<span class="note" data-action-sentence="${action}">${escapeHtml(nodeActionSentence(action, node, state, pullRequests))}</span>`,
        "</form>",
      ].join(""),
    )
    .join("");
}

/** The node page's "Actions" section: the forms, under their heading. */
export function nodeActionsSection(
  node: Node,
  state: State,
  owner: string,
  repo: string,
  setting?: MergeRule,
): string {
  const forms = nodeActionForms(node, state, owner, repo, undefined, setting);
  if (forms === "") return "";
  return [
    "<section data-actions>",
    "<h2>Actions</h2>",
    '<p class="note">Each commits one change to the state file on the default branch, as the service.</p>',
    forms,
    "</section>",
  ].join("\n");
}

export function nodeNoticePath(
  owner: string,
  repo: string,
  id: string,
): string {
  return `${projectPath(owner, repo)}/node/${encodeURIComponent(id)}/notice`;
}

/**
 * "Note friction here" (P5-N111, criterion 3): one line of text, one
 * action, writing an improvement entry with the node as its place —
 * never one of the lifecycle radios above, so it settles nothing and
 * needs no note of its own. The answer is shown as an operation's is
 * (P5-N087): JSON for the script, a plain page otherwise.
 */
export function nodeNoticeForm(
  node: Node,
  owner: string,
  repo: string,
): string {
  return [
    `<form class="operate" method="post" action="${nodeNoticePath(owner, repo, node.id)}" data-node-notice="${escapeHtml(node.id)}">`,
    `<input type="text" name="text" size="50" maxlength="${IMPROVEMENT_TEXT_MAX_CHARS}" placeholder="Note friction here, for the improvement list" aria-label="Notice text" required>`,
    `<button type="submit">Note friction</button>`,
    "</form>",
  ].join("");
}

/** The node page's "Improvement" section: the notice form, under its
 * own heading, beside the lifecycle actions above it. */
export function nodeNoticeSection(
  node: Node,
  owner: string,
  repo: string,
): string {
  return [
    "<section data-notice>",
    "<h2>Improvement</h2>",
    '<p class="note">Writes one entry to the project\'s improvement list, naming this node.</p>',
    nodeNoticeForm(node, owner, repo),
    "</section>",
  ].join("\n");
}

/** The line a page shows after a write it was redirected from: the
 * commit, and whether this page already reads it. */
export function committedLine(
  repo: RepoCoordinates,
  committed: string | undefined,
  pageSha: string,
  newTab = false,
): string {
  if (committed === undefined) return "";
  const shown =
    committed === pageSha
      ? "This page reads it."
      : `This page reads ${escapeHtml(pageSha.slice(0, 7))}; reload until it shows the new commit.`;
  const attrs = newTab ? ' target="_blank" rel="noopener"' : "";
  return `<p class="committed" data-committed="${escapeHtml(committed)}">Committed as <a href="${escapeHtml(commitUrl(repo, committed))}"${attrs}><code>${escapeHtml(committed.slice(0, 7))}</code></a>. ${shown}</p>`;
}
