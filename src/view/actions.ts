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
  type Offer,
} from "../model/loop.js";
import type { Decision, Node, State } from "../model/schema.js";
import {
  commitUrl,
  escapeHtml,
  richText,
  type RepoCoordinates,
} from "./html.js";
import { projectPath, type PullRequestPanelInfo } from "./parts.js";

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
): string {
  const actions = nodeActions(node, state);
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
): string {
  const forms = nodeActionForms(node, state, owner, repo);
  if (forms === "") return "";
  return [
    "<section data-actions>",
    "<h2>Actions</h2>",
    '<p class="note">Each commits one change to the state file on the default branch, as the service.</p>',
    forms,
    "</section>",
  ].join("\n");
}

/** Where the owner's attention form on a budgeted node posts its
 * minutes (P6-N011, criterion 3). */
export function nodeAttentionPath(
  owner: string,
  repo: string,
  id: string,
): string {
  return `${projectPath(owner, repo)}/node/${encodeURIComponent(id)}/attention`;
}

/** Where the owner's revert mark on a node's pull request posts
 * (P6-N011, criterion 5, D453's default). */
export function nodeRevertedPath(
  owner: string,
  repo: string,
  id: string,
): string {
  return `${projectPath(owner, repo)}/node/${encodeURIComponent(id)}/reverted`;
}

/** The owner's own estimate of their attention on this node's run, in
 * minutes (P6-N011, "The owner's own estimate in minutes"): present
 * once the node carries a `run-started` line, before and after the
 * run's own end, since the owner enters the figure when writing the
 * report. The last entry for a run wins (the route's own rule); this
 * form carries no run number of its own, the route taking the node's
 * latest. */
export function attentionForm(
  node: Node,
  owner: string,
  repo: string,
  hasRun: boolean,
): string {
  if (!hasRun) return "";
  return [
    `<form class="act" method="post" action="${nodeAttentionPath(owner, repo, node.id)}" data-attention-form>`,
    `<label>Your attention on this run, in minutes: <input type="number" name="minutes" min="1" step="1" required></label>`,
    `<button type="submit">Record</button>`,
    "</form>",
  ].join("");
}

/** The owner's mark that a merged pull request of this node was
 * reverted (P6-N011, "The counts", D453's default): nothing in the
 * service reverts a merge or reads one from GitHub, so this is the
 * owner's own say, one small form per pull request the node names. */
export function revertedForms(
  node: Node,
  state: State,
  owner: string,
  repo: string,
): string {
  const prs = pullRequestsOf(state, node.id);
  if (prs.length === 0) return "";
  return prs
    .map((pr) =>
      [
        `<form class="act" method="post" action="${nodeRevertedPath(owner, repo, node.id)}" data-reverted-form="${escapeHtml(pr)}">`,
        `<input type="hidden" name="pr" value="${escapeHtml(pr)}">`,
        `<button type="submit">Mark ${escapeHtml(pr)} reverted</button>`,
        "</form>",
      ].join(""),
    )
    .join("");
}

/** The node page's "Attention" section (P6-N011): the owner's minutes
 * form and the revert marks, under one heading; empty when neither
 * applies. */
export function attentionSection(
  node: Node,
  state: State,
  owner: string,
  repo: string,
  hasRun: boolean,
): string {
  const minutes = attentionForm(node, owner, repo, hasRun);
  const reverted = revertedForms(node, state, owner, repo);
  if (minutes === "" && reverted === "") return "";
  return [
    "<section data-attention-section>",
    "<h2>Attention</h2>",
    minutes,
    reverted,
    "</section>",
  ].join("\n");
}

/** The line a page shows after a write it was redirected from: the
 * commit, and whether this page already reads it. */
export function committedLine(
  repo: RepoCoordinates,
  committed: string | undefined,
  pageSha: string,
): string {
  if (committed === undefined) return "";
  const shown =
    committed === pageSha
      ? "This page reads it."
      : `This page reads ${escapeHtml(pageSha.slice(0, 7))}; reload until it shows the new commit.`;
  return `<p class="committed" data-committed="${escapeHtml(committed)}">Committed as <a href="${escapeHtml(commitUrl(repo, committed))}"><code>${escapeHtml(committed.slice(0, 7))}</code></a>. ${shown}</p>`;
}
