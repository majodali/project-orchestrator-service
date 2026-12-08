/**
 * The tree page, `GET /view` (the rebuild plan, milestone 2; the view
 * redesigned for comprehension, attention, progress and reach, node
 * P5-N050, child C1, "the page that fits one screen"). The page is
 * three bands that never scroll the page itself (band 1, the project
 * bar; band 2, the progress strip; band 3, the tree and the panel,
 * each scrolling on its own) — docs/specs/p5-n050-view-redesign.md,
 * "The proposed layout" and "The contract in the page":
 *
 * - band 1 (`data-band="project"`, at most 40px): the project select,
 *   one status chip per status that can need action (needs you,
 *   blocked, running, ready), and the commit's provenance collapsed
 *   behind a `<details>` (`data-provenance`) — the repository, the
 *   full commit, the requested ref, the fetch time and the source
 *   line's authority sentence appear only once it is opened;
 * - band 2 (`data-band="progress"`): the left and middle are the
 *   progress and velocity strip (P5-N066, C4) — the done-against-total
 *   count and the per-line figures, and the velocity text and 14-day
 *   chart; the right is the highlights panel (P5-N052), which merged
 *   ahead of both children onto the place the specification names for
 *   it;
 * - band 3 (`data-band="work"`): the tree left, the panel right, each
 *   its own scroll container, filling what bands 1 and 2 leave.
 *
 * A tree row is one line: the status mark in the gutter
 * (./parts.ts's `gutterMark`, node P5-N064, C2), the fold triangle (CSS, `summary::before`),
 * the title and its identifier, and, when the node has open decisions,
 * their count — nothing else. The stage word, the outcome sentence,
 * the "N … below" flags, a hold's reason, a "paused by" note and
 * D222's quasi flag all go from the row (the specification's "What is
 * removed from the page"; D438's "Nine classes six marks" keeps D222's
 * quasi-status as a visual edge instead of text, `data-quasi` /
 * `data-quasi-strong`, not a word on the row). The hold's reason and
 * the open decisions' own text still show in the node panel when the
 * node is selected (./nodePanel.ts already carries both). A node's
 * `data-paused-by` is kept as an attribute with no text, for a later
 * child to read.
 *
 * The children's bar (C3, ./parts.ts's `childrenBar`) sits on a
 * parent row that has at least one descendant: one row of segments,
 * the six marks' colours in `GUTTER_MARK_ORDER`, each width
 * proportional to that status's count over the node's descendants —
 * `descendantMarkCounts` below. No descendants, no bar.
 *
 * What this child does NOT build, per D439 (each child is independent
 * and takes whatever has merged): the progress strip's content (C4)
 * and the panel's reordering (C7). C2 (the six gutter marks with their
 * own glyphs, D438) is built below, in `gutterMark`. The owner's queue
 * in the empty panel (C6, ./nodePanel.ts's `renderOwnerQueue`) fills
 * the aside this child leaves empty when nothing is selected. The
 * search box above the tree (C5, node P5-N067) now replaces the four
 * fold-preset links this page used to show there; the "Next needing
 * you" control stays beside it, since the
 * specification's own proposed layout keeps it and no child retires
 * it. The per-node fold state still survives a reload (D224): without
 * a mode switcher to read as "active", `./appScript.ts` simply always
 * saves and restores each node's own `<details>` state, independent of
 * `mode` — the practical effect (a shareable `?open=` link's fold
 * state is remembered until the next one) is unchanged, so no
 * coverage is lost, only the visible "active mode" indicator, which
 * had no criterion of its own.
 *
 * "Collapse all" and the row's shown-of-total count (D476, node
 * P5-N075) now join the search box above the tree too:
 * `collapseAllControl` renders the button, `./appScript.ts` closes
 * every node's own `<details>` on a click of it, the same one toggle
 * already saves and restores (D224) — no new persistence of its own.
 * `shownCountControl` renders the count from this page's own default
 * fold (`defaultShownCount`, below, sharing `isDefaultOpen` with
 * `renderTree` so the two never disagree); once the script runs it
 * keeps the number current from the rendered rows' own visibility on
 * every fold or search change, so it reads "the matches reachable"
 * while a search is active and "what the fold state shows" once it is
 * cleared, with no branch of its own either here or there.
 *
 * The four counts "needs you", "blocked", "running" and "ready" move
 * from the old counts line into band 1's chips, under the same
 * `data-count-owner` / `data-count-blocked` / `data-count-flight` /
 * `data-count-ready` attribute names as before (the contract's
 * "existing attributes keep their names" extends to this scheme by
 * analogy). The other three the old line carried — open decisions,
 * waiting on a dependency, done of total — have no home on this page
 * until a later child gives them one (band 2's "done against total",
 * C4, built by P5-N066): dropped for now, not carried over, per D439.
 *
 * Each chip is no longer display-only (node P5-N090): a press opens a
 * list, under it, of every node the chip counts, by badge, title and
 * id — the same nodes `statusChips`' own count comes from, so the two
 * can never disagree. Choosing one (`./appScript.ts`'s own
 * `[data-chip-select]` handler, never the tree's `[data-select]`)
 * closes the list, unfolds the node's row in the tree, brings it into
 * sight, and shows the node in the panel. `.band1`'s own
 * `overflow:hidden` (above, kept for the row's 40px cap) would clip
 * the open list, a sibling of band 2 below it, so `./html.ts`'s own
 * stylesheet lifts it only while a list is open (`:has()`), the same
 * way `.provenance-body` already escapes it by never giving any
 * ancestor between itself and band1 a `position` of its own.
 */

import {
  childrenOf,
  classifyAll,
  nodesById,
  openTaskByNode,
  pausedBy,
  recentlyFinished,
  recentlyFinishedKind,
  shownNodes,
  verificationStatusOf,
  VERIFICATION_STATUS_LABEL,
  type Finding,
  type NodeClass,
} from "../model/check.js";
import { lineOf } from "../model/loop.js";
import { sortLineIds } from "../model/lines.js";
import type { Decision, Node, State } from "../model/schema.js";
import type { Project } from "../projects.js";
import {
  committedLine,
  decisionForm,
  decisionNoticeForm,
  pageNoticeForm,
} from "./actions.js";
import { renderHighlightsPanel } from "./highlightsPanel.js";
import { errorsPagePath } from "./errorsPage.js";
import { flowsPagePath } from "./flowsPage.js";
import { improvementsPagePath } from "./improvementsPage.js";
import { measuresPagePath } from "./measuresPage.js";
import type { PageCommit } from "./html.js";
import { renderOwnerQueue } from "./nodePanel.js";
import { renderProgressStrip } from "./progressStrip.js";
import {
  escapeHtml,
  pageHeader,
  pageShell,
  projectSelect,
  richText,
  sourceLine,
  viewLink,
} from "./html.js";
import {
  changedSinceBasePath,
  childrenBar,
  classBadge,
  deploymentWaitsSection,
  failedWatchesSection,
  GUTTER_MARK_ORDER,
  gutterMark,
  markForClass,
  nodeHref,
  nodePanelBasePath,
  projectPath,
  treeSkeletonPath,
  type GutterMark,
} from "./parts.js";
import type { DeploymentWait } from "./deploymentWaits.js";
import type { FailedWatch } from "./mergeWatchFailures.js";
import type { StateAtPage } from "./stateRead.js";
import { STATE_PATH } from "./stateRead.js";

export const OPEN_MODES = ["owner", "active", "all", "roots"] as const;
export type OpenMode = (typeof OPEN_MODES)[number];

export function openMode(value: string | undefined): OpenMode {
  return (OPEN_MODES as readonly string[]).includes(value ?? "")
    ? (value as OpenMode)
    : "owner";
}

/** The title link selects the node (P5-N017, X1): the script takes the
 * click over and fetches the panel in place of a navigation; the href
 * still points at the full node page, so a middle-click, a modifier
 * click, or a request with no script running all still work. */
function titleLink(n: Node, commit: PageCommit): string {
  return `<a class="row-title" data-node-link data-select="${escapeHtml(n.id)}" href="${escapeHtml(nodeHref(commit.owner, commit.repo, n.id, commit.requestedRef))}">${escapeHtml(n.title)}</a> <span class="id" data-node-id>${escapeHtml(n.id)}</span>`;
}

/** An author's free text, with its line breaks and blank lines shown
 * as written and a backtick run in the page's code style (P2-N077). */
function richSpan(value: string, extraClass = ""): string {
  return `<span class="pre${extraClass ? ` ${extraClass}` : ""}">${richText(value)}</span>`;
}

/** The "Problems found" section, or nothing when there are none. */
export function problemsSection(findings: Finding[]): string {
  if (findings.length === 0) return "";
  const items = findings.map(
    (f) =>
      `<li data-problem data-severity="${f.severity}">${escapeHtml(f.severity)}, invariant ${f.invariant}${f.subject ? `, ${escapeHtml(f.subject)}` : ""}: ${escapeHtml(f.message)}</li>`,
  );
  return [
    '<section class="problems" data-problems>',
    "<h2>Problems found</h2>",
    `<p class="note">What <code>plan-state check</code> reports for <code>${escapeHtml(STATE_PATH)}</code> at this commit.</p>`,
    "<ul>",
    ...items,
    "</ul>",
    "</section>",
  ].join("\n");
}

/** A project decision, on no node, with the form that closes it: the
 * one place an open decision's question still shows outside the node
 * panel, since it names no node whose panel it could sit in. */
function projectDecision(d: Decision, owner: string, repo: string): string {
  const dflt = d.default
    ? ` <span class="note">Default: ${richSpan(d.default)}</span>`
    : "";
  return `<li id="${escapeHtml(d.id)}" data-open-decision="${escapeHtml(d.id)}"><span class="id">${escapeHtml(d.id)}</span> ${richSpan(d.question)}${dflt}${decisionForm(d, owner, repo)}${decisionNoticeForm(d, owner, repo)}</li>`;
}

/** Counts over a node's subtree, the node itself included: the four
 * statuses the removed lists stood for ("Needs you" is `owner` plus
 * `decisions`, "Ready" is `actionable`, "Running" is `inFlight`, "Just
 * finished" is `quasi`, D222). Exported for the tree skeleton
 * (node P5-N020, X3 of the specification of P5-N003), which carries
 * the same per-node counts without the tree's own markup, and for the
 * default-fold computation below. */
export interface Below {
  owner: number;
  inFlight: number;
  decisions: number;
  actionable: number;
  quasi: number;
}

/** One node's own counts, itself only, no subtree. `waitingNodeIds`
 * reuses the "owner" count and mark for a node a standing deployment
 * wait's head commit matches (P5-N096 child B, D592): not a seventh
 * class, derived in the view beside the node's own class, so a `done`
 * node this set names still counts here exactly as a `gated` one
 * would. */
export function ownBelow(
  n: Node,
  classes: Map<string, NodeClass>,
  openDecisions: Map<string, Decision[]>,
  quasi: Set<string>,
  waitingNodeIds: ReadonlySet<string> = new Set(),
): Below {
  const cls = classes.get(n.id);
  return {
    owner: cls === "gated" || waitingNodeIds.has(n.id) ? 1 : 0,
    inFlight: cls === "in-flight" ? 1 : 0,
    decisions: openDecisions.get(n.id)?.length ?? 0,
    actionable: cls === "actionable" ? 1 : 0,
    quasi: quasi.has(n.id) ? 1 : 0,
  };
}

export function countBelow(
  state: State,
  classes: Map<string, NodeClass>,
  openDecisions: Map<string, Decision[]>,
  quasi: Set<string>,
  waitingNodeIds: ReadonlySet<string> = new Set(),
): Map<string, Below> {
  const children = childrenOf(state);
  const out = new Map<string, Below>();
  const visit = (n: Node): Below => {
    const own = ownBelow(n, classes, openDecisions, quasi, waitingNodeIds);
    for (const c of children.get(n.id) ?? []) {
      const b = visit(c);
      own.owner += b.owner;
      own.inFlight += b.inFlight;
      own.decisions += b.decisions;
      own.actionable += b.actionable;
      own.quasi += b.quasi;
    }
    out.set(n.id, own);
    return own;
  };
  for (const n of state.nodes) if (n.parent === null) visit(n);
  return out;
}

/** Whether a node's own status needs the owner: the sense "the next
 * node that needs them" (the control below) and the default unfold
 * both use. */
export function needsAttention(b: Below): boolean {
  return b.owner > 0 || b.decisions > 0;
}

/** Whether a node opens by the server's own default fold, before the
 * owner's own fold state (kept in `localStorage`) overlays it: every
 * node in `all` mode, depth 0 only in `roots` mode, a node that needs
 * the owner, or, in `active` mode, one with work in flight below it.
 * Shared by `renderTree`'s own `open` attribute and `defaultShownCount`
 * below (node P5-N075), so the two can never disagree about what the
 * default fold shows. */
export function isDefaultOpen(
  n: Node,
  depth: number,
  mode: OpenMode,
  below: Map<string, Below>,
): boolean {
  if (mode === "all") return true;
  if (mode === "roots") return depth === 0;
  const b = below.get(n.id)!;
  if (needsAttention(b)) return true;
  return mode === "active" && b.inFlight > 0;
}

/** How many of `state`'s nodes show at that same default fold, before
 * the owner's own `localStorage` state or a search overlays it (the
 * row above the tree's shown-of-total count, node P5-N075, criterion
 * 2): a node shows when every one of its ancestors opens by
 * `isDefaultOpen`, the same test that decides each ancestor's own
 * `<details>` in `renderTree`. */
export function defaultShownCount(
  state: State,
  classes: Map<string, NodeClass>,
  openDecisions: Map<string, Decision[]>,
  quasi: Set<string>,
  mode: OpenMode,
  waitingNodeIds: ReadonlySet<string> = new Set(),
): number {
  const children = childrenOf(state);
  const below = countBelow(
    state,
    classes,
    openDecisions,
    quasi,
    waitingNodeIds,
  );
  let count = 0;
  const visit = (n: Node, depth: number, ancestorsOpen: boolean): void => {
    if (ancestorsOpen) count++;
    const kids = children.get(n.id) ?? [];
    if (kids.length === 0) return;
    const open = ancestorsOpen && isDefaultOpen(n, depth, mode, below);
    for (const k of kids) visit(k, depth + 1, open);
  };
  for (const n of state.nodes) if (n.parent === null) visit(n, 0, true);
  return count;
}

function emptyMarkCounts(): Record<GutterMark, number> {
  const out = {} as Record<GutterMark, number>;
  for (const mark of GUTTER_MARK_ORDER) out[mark] = 0;
  return out;
}

/** A node's descendants, counted into the six marks (node P5-N065,
 * C3): the bar counts the whole subtree below a node, not its
 * immediate children — "a parent whose one child is itself the parent
 * of thirty says nothing" — so an in-progress (or parked) descendant
 * contributes nothing of its own and recursion carries on into its
 * children instead. The node itself is never counted into its own
 * bar. */
export function descendantMarkCounts(
  state: State,
  classes: Map<string, NodeClass>,
): Map<string, Readonly<Record<GutterMark, number>>> {
  const children = childrenOf(state);
  const out = new Map<string, Readonly<Record<GutterMark, number>>>();
  const visit = (n: Node): Record<GutterMark, number> => {
    const own = emptyMarkCounts();
    for (const c of children.get(n.id) ?? []) {
      const mark = markForClass(classes.get(c.id)!);
      if (mark !== null) own[mark] += 1;
      const sub = visit(c);
      for (const m of GUTTER_MARK_ORDER) own[m] += sub[m];
    }
    out.set(n.id, own);
    return own;
  };
  for (const n of state.nodes) if (n.parent === null) visit(n);
  return out;
}

/** The open decisions keyed to the node whose row carries them: a
 * decision on a hidden check node has no row of its own, so it is
 * keyed to the node the check verifies instead, among `shownIds`.
 * Exported so the tree skeleton (X3) counts decisions the same way
 * the tree itself does. */
export function openDecisionsByNode(
  state: State,
  shownIds: Set<string>,
  fullById: Map<string, Node>,
): Map<string, Decision[]> {
  const openDecisions = new Map<string, Decision[]>();
  for (const d of state.decisions) {
    if (d.chosen !== null) continue;
    let key = d.node ?? "";
    if (key !== "" && !shownIds.has(key)) {
      key = fullById.get(key)?.parent ?? key;
    }
    if (!openDecisions.has(key)) openDecisions.set(key, []);
    openDecisions.get(key)!.push(d);
  }
  return openDecisions;
}

/** The decision count badge (criterion 4: at most two text elements
 * besides the title, the identifier and this count), or nothing when
 * the node has none open. */
function decisionCountBadge(n: Node, count: number): string {
  if (count === 0) return "";
  return ` <span class="dcount" data-decisions-of="${escapeHtml(n.id)}">${count}</span>`;
}

function treeRow(
  n: Node,
  cls: NodeClass,
  decisionCount: number,
  bar: Readonly<Record<GutterMark, number>> | undefined,
  commit: PageCommit,
): string {
  const barHtml = bar ? childrenBar(bar) : "";
  return `${gutterMark(cls)}${titleLink(n, commit)}${decisionCountBadge(n, decisionCount)}${barHtml}`;
}

/** The ids of `n.after` that have a row of their own in this tree
 * (P5-N023, X6): a hidden check node can be named in `after` but
 * carries no row to highlight. */
function shownAfter(n: Node, byId: Map<string, Node>): string[] {
  return n.after.filter((id) => byId.has(id));
}

/** The node a decision or a check node's own id is found under (node
 * P5-N088, criteria 1 to 3): itself for a work node, its parent for a
 * check node — a hidden check node carries no row of its own to
 * select, and a decision on one is "reached the same way" the
 * criteria ask for a check node's own id. */
function carryingNodeId(
  id: string,
  fullById: Map<string, Node>,
): string | null {
  const n = fullById.get(id);
  if (!n) return null;
  return n.kind === "check" ? n.parent : n.id;
}

/** One entry the search index below carries for a decision or a
 * check node: the id the owner might type, and the node whose row
 * should show as a match (../view/appScript.ts). `text` is the
 * decision's own question and summary, absent for a check node. */
interface SearchIndexEntry {
  id: string;
  node: string;
  text?: string;
}

/** The search box's own index of what the tree itself must never
 * carry (node P5-N063, C1, criterion 6: no decision's question
 * anywhere inside `[data-tree]`, still binding): a decision's id and
 * text, open or closed, and a check node's id, each resolved to the
 * node whose row the owner should land on (`carryingNodeId`).
 * Rendered once, outside the tree, as an attribute on an otherwise
 * empty, hidden element — never a `<script>` (V11: `script-src 'self'`
 * leaves this page none to spare, and `../view/appScript.ts` is
 * already the one it loads) — for that script to read and extend its
 * row match. Nothing when there is neither a decision nor a check
 * node to index. */
function searchIndexAttr(state: State, fullById: Map<string, Node>): string {
  const decisions: SearchIndexEntry[] = [];
  for (const d of state.decisions) {
    if (d.node === null) continue;
    const node = carryingNodeId(d.node, fullById);
    if (node === null) continue;
    decisions.push({
      id: d.id,
      node,
      text: `${d.question} ${d.summary ?? ""}`.trim(),
    });
  }
  const checks: SearchIndexEntry[] = [];
  for (const n of state.nodes) {
    if (n.kind !== "check" || n.parent === null) continue;
    checks.push({ id: n.id, node: n.parent });
  }
  if (decisions.length === 0 && checks.length === 0) return "";
  const payload = JSON.stringify({ decisions, checks });
  return `<div hidden data-search-index="${escapeHtml(payload)}"></div>`;
}

function renderTree(
  state: State,
  classes: Map<string, NodeClass>,
  openDecisions: Map<string, Decision[]>,
  quasi: Set<string>,
  questioned: Set<string>,
  mode: OpenMode,
  commit: PageCommit,
  fullState: State,
  fullById: Map<string, Node>,
  openTasks: Map<string, string[]>,
  waitingNodeIds: ReadonlySet<string> = new Set(),
): string {
  const children = childrenOf(state);
  const byId = nodesById(state);
  const below = countBelow(
    state,
    classes,
    openDecisions,
    quasi,
    waitingNodeIds,
  );
  const bars = descendantMarkCounts(state, classes);
  const isOpen = (n: Node, depth: number): boolean =>
    isDefaultOpen(n, depth, mode, below);
  const visit = (n: Node, depth: number): string => {
    const kids = children.get(n.id) ?? [];
    const cls = classes.get(n.id)!;
    const own = ownBelow(n, classes, openDecisions, quasi, waitingNodeIds);
    const attention = needsAttention(own) ? " attention" : "";
    // A check child hidden from this filtered `state` still carries
    // the node's own verification status (node P5-N100, criterion 1):
    // read against the full, unfiltered state, since "waiting for a
    // reviewer" is exactly the case `isHiddenCheck` hides.
    const verifyStatus = verificationStatusOf(
      n,
      fullState,
      fullById,
      openTasks,
    );
    const verifyAttr = verifyStatus
      ? ` data-verify-status="${escapeHtml(verifyStatus)}" title="${escapeHtml(VERIFICATION_STATUS_LABEL[verifyStatus])}"`
      : "";
    // Found in tree order by the "next" control (../view/appScript.ts),
    // which needs no other field: the row's own status already says
    // why.
    const attentionAttr = needsAttention(own) ? " data-attention" : "";
    const isQuasi = quasi.has(n.id);
    const isQuestioned = isQuasi && questioned.has(n.id);
    // D222's quasi-status is a visual edge now (D438's "Nine classes
    // six marks"), not a text flag: an attribute only, for CSS and for
    // the background patch (../view/appScript.ts) to read and write.
    const quasiAttr = isQuasi
      ? isQuestioned
        ? " data-quasi data-quasi-strong"
        : " data-quasi"
      : "";
    const paused = pausedBy(n, byId);
    const pausedAttr = paused
      ? ` data-paused-by="${escapeHtml(paused.id)}"`
      : "";
    const hasDescendants = kids.length > 0;
    const row = treeRow(
      n,
      cls,
      openDecisions.get(n.id)?.length ?? 0,
      hasDescendants ? bars.get(n.id) : undefined,
      commit,
    );
    // What this node waits for, among the shown nodes: the script
    // reads this to highlight, on selection, what a node requires and
    // what requires it (P5-N023, X6). Today that is `after`; once C2
    // (P3-N027) gives edges their own field, this reads those instead.
    const after = shownAfter(n, byId);
    const afterAttr =
      after.length > 0
        ? ` data-after="${after.map(escapeHtml).join(" ")}"`
        : "";
    // Not shown as text (criterion 4 keeps the row to the title, the
    // identifier and the decision count): read only by the search box
    // (../view/appScript.ts, C5) so a term matching the outcome, not
    // the title, still finds the node.
    const outcomeAttr = n.outcome
      ? ` data-outcome="${escapeHtml(n.outcome)}"`
      : "";
    if (kids.length === 0) {
      return `<li data-node="${escapeHtml(n.id)}"${attentionAttr}${quasiAttr}${pausedAttr}${afterAttr}${outcomeAttr}${verifyAttr}><div class="leaf${attention}">${row}</div></li>`;
    }
    const open = isOpen(n, depth) ? " open" : "";
    return [
      `<li data-node="${escapeHtml(n.id)}"${attentionAttr}${quasiAttr}${pausedAttr}${afterAttr}${outcomeAttr}${verifyAttr}><details${open}><summary class="${attention.trim()}">${row}</summary>`,
      "<ul>",
      ...kids.map((k) => visit(k, depth + 1)),
      "</ul>",
      "</details></li>",
    ].join("\n");
  };
  return [
    // `data-tree-base` (X3): the skeleton the script fetches on a
    // background update in place of the whole page
    // (../view/appScript.ts; node P5-N020). `data-project-path` (P2-N057):
    // this project's own view base, so the script can build mode-free
    // fold restoration and scope its `localStorage` keys without a
    // project argument of its own.
    `<ul class="tree" data-tree data-tree-base="${escapeHtml(treeSkeletonPath(commit.owner, commit.repo))}" data-project-path="${escapeHtml(projectPath(commit.owner, commit.repo))}">`,
    ...lineGroupedRows(state, visit),
    "</ul>",
  ].join("\n");
}

/** A plan line's name and purpose, above that line's roots (P5-N099):
 * an `<li data-line>` carrying no `data-node`, so it is invisible to
 * every client behaviour keyed on that attribute (the fold restore,
 * the shown-of-total count and the selection) — only the search box
 * (./appScript.ts) reads `data-line` on its own, to hide and restore
 * a header by the same rule it applies to a row. Lines are shown in
 * ascending numeric order of the line's number; within a line the
 * roots keep the state file's own order, unchanged (criteria 8, 9,
 * 10). A line with no entry in `state.lines` renders its roots as
 * before, with no header. With no `lines` section at all, roots are
 * not grouped at all: each stays exactly where it is in the file —
 * grouping by line, even stably, would move a line's second root next
 * to its first when the two are not already adjacent. */
function lineGroupedRows(
  state: State,
  visit: (n: Node, depth: number) => string,
): string[] {
  const roots = state.nodes.filter((n) => n.parent === null);
  if (state.lines === undefined) {
    return roots.map((root) => visit(root, 0));
  }
  const rootsByLine = new Map<string, Node[]>();
  for (const root of roots) {
    const line = lineOf(root.id);
    const group = rootsByLine.get(line);
    if (group) group.push(root);
    else rootsByLine.set(line, [root]);
  }
  // Once the section exists, the lines sort by `state.lineOrder` when
  // it is given, else ascending (criterion 8, and the owner's further
  // criterion).
  const lineIds = sortLineIds([...rootsByLine.keys()], state.lineOrder);
  const rows: string[] = [];
  for (const lineId of lineIds) {
    const entry = state.lines?.[lineId];
    if (entry) rows.push(lineHeaderRow(lineId, entry));
    for (const root of rootsByLine.get(lineId)!) rows.push(visit(root, 0));
  }
  return rows;
}

function lineHeaderRow(
  lineId: string,
  entry: { name: string; purpose: string },
): string {
  return (
    `<li data-line="${escapeHtml(lineId)}"><div class="line-header">` +
    `<span class="line-name">${escapeHtml(entry.name)}</span> ` +
    `<span class="id">(${escapeHtml(lineId)})</span>` +
    `<span class="line-purpose">${escapeHtml(entry.purpose)}</span>` +
    `</div></li>`
  );
}

/** A status's own nodes, the same filter the chip's count uses (work
 * nodes only — a check node's own verification or decision already
 * shows up as its parent work node's class, never the check node's
 * own, so the list a chip opens is always a row the tree shows). */
function nodesOfClass(
  state: State,
  classes: Map<string, NodeClass>,
  cls: NodeClass,
): Node[] {
  return state.nodes.filter(
    (n) => n.kind !== "check" && classes.get(n.id) === cls,
  );
}

/** The "needs you" chip's own nodes (P5-N096 child B, D592): every
 * `gated` node, plus any node — of whatever class, typically `done` —
 * a standing deployment wait's head commit matches, reusing the mark
 * rather than adding to it. The chip's count and its dropdown list
 * both come from this same set, so the two never disagree. */
function ownerAttentionNodes(
  state: State,
  classes: Map<string, NodeClass>,
  waitingNodeIds: ReadonlySet<string>,
): Node[] {
  return state.nodes.filter(
    (n) =>
      n.kind !== "check" &&
      (classes.get(n.id) === "gated" || waitingNodeIds.has(n.id)),
  );
}

/** One chip's dropdown (node P5-N090, criteria 1 to 3): every node it
 * counts, by badge, title and id; `data-chip-select`, picked up by
 * `./appScript.ts`'s own handler, not the tree's `[data-select]`, so a
 * choice can close the list and unfold + scroll the node's row before
 * selecting it, rather than just select it as a dependency link does. */
function chipList(
  status: string,
  nodes: readonly Node[],
  classes: Map<string, NodeClass>,
): string {
  const items = nodes
    .map(
      (n) =>
        `<li><button type="button" class="linklike" data-chip-select="${escapeHtml(n.id)}">${classBadge(classes.get(n.id)!)} ${escapeHtml(n.title)} <span class="id">${escapeHtml(n.id)}</span></button></li>`,
    )
    .join("");
  return `<ul class="chip-list" id="chip-list-${status}" data-chip-list="${status}" hidden>${items}</ul>`;
}

/** Band 1's status chips: one per status that can need action, each
 * carrying the same `data-count-*` attribute the old counts line used
 * (the specification's contract: existing attributes keep their
 * names), and now each opening its own dropdown list (node P5-N090)
 * rather than sitting display-only. */
function statusChips(
  state: State,
  classes: Map<string, NodeClass>,
  waitingNodeIds: ReadonlySet<string> = new Set(),
): string {
  const chip = (
    status: string,
    attr: string,
    nodes: Node[],
    label: string,
  ): string => {
    const n = nodes.length;
    return [
      '<div class="chip-wrap" data-chip-wrap>',
      `<button type="button" class="chip" data-chip="${status}" ${attr}="${n}" aria-expanded="false" aria-controls="chip-list-${status}">${n} ${label}</button>`,
      chipList(status, nodes, classes),
      "</div>",
    ].join("");
  };
  return [
    '<div class="chips" data-chips>',
    chip(
      "owner",
      "data-count-owner",
      ownerAttentionNodes(state, classes, waitingNodeIds),
      "needs you",
    ),
    chip(
      "blocked",
      "data-count-blocked",
      nodesOfClass(state, classes, "blocked"),
      "blocked",
    ),
    chip(
      "flight",
      "data-count-flight",
      nodesOfClass(state, classes, "in-flight"),
      "running",
    ),
    chip(
      "ready",
      "data-count-ready",
      nodesOfClass(state, classes, "actionable"),
      "ready",
    ),
    "</div>",
  ].join("");
}

/** Band 1's collapsed provenance control (criterion 7): the
 * repository, the full commit, the requested ref, the fetch time and
 * the source line's authority sentence appear only once it is opened;
 * closed, only this summary line shows. The page's own notice control
 * (P5-N112) rides inside the same body, at no height cost of its own:
 * the landing page's height is fixed (node P5-N063), so a control with
 * a summary line of its own would cost it a node row, the same as the
 * section every other page carries (./actions.ts's `pageNoticeForm`,
 * never `pageNoticeSection` here). */
function provenanceControl(commit: PageCommit, selfPath: string): string {
  const ref = commit.requestedRef ?? commit.resolvedRef;
  const sha7 = commit.sha.slice(0, 7);
  return [
    '<details class="provenance" data-provenance>',
    `<summary>${escapeHtml(ref)} · <code>${escapeHtml(sha7)}</code> · updated 0s ago</summary>`,
    '<div class="provenance-body">',
    pageHeader(commit, selfPath),
    sourceLine(commit, commit.sha),
    pageNoticeForm(selfPath),
    "</div>",
    "</details>",
  ].join("\n");
}

/** Band 1, one row of at most 40px (criterion 7): the project select,
 * the status chips and the collapsed provenance control. */
function bandOne(
  state: State,
  classes: Map<string, NodeClass>,
  commit: PageCommit,
  projects: readonly Project[],
  selfPath: string,
  waitingNodeIds: ReadonlySet<string> = new Set(),
): string {
  return [
    '<div class="band1" data-band="project">',
    projectSelect(projects, commit),
    statusChips(state, classes, waitingNodeIds),
    provenanceControl(commit, selfPath),
    "</div>",
  ].join("\n");
}

/** Band 2: left and middle are the progress and velocity strip
 * (P5-N066, C4, ./progressStrip.ts) — the done-against-total count,
 * the per-line figures, the velocity text and the 14-day chart. The
 * highlights panel (P5-N052) merged ahead of this child, onto the
 * band 2 the specification names for it ("Right: the highlights
 * panel, its latest account in two lines"); nothing shown before the
 * first `highlights_set` (`renderHighlightsPanel`'s own rule). */
function bandTwo(
  state: State,
  classes: Map<string, NodeClass>,
  nowMs: number,
  commit: PageCommit,
  errorCount24h: number | null,
): string {
  const open = state.improvements?.length ?? 0;
  const improvementsHref = viewLink(
    improvementsPagePath(commit.owner, commit.repo),
    commit.requestedRef,
  );
  const errorsHref = viewLink(
    errorsPagePath(commit.owner, commit.repo),
    commit.requestedRef,
  );
  const measuresHref = viewLink(
    measuresPagePath(commit.owner, commit.repo),
    commit.requestedRef,
  );
  const flowsHref = viewLink(
    flowsPagePath(commit.owner, commit.repo),
    commit.requestedRef,
  );
  return [
    '<div class="band2" data-band="progress">',
    renderProgressStrip(state, classes, nowMs),
    '<div class="progress-right">',
    renderHighlightsPanel(state, classes, nowMs),
    `<p class="note"><a href="${escapeHtml(improvementsHref)}" data-improvements-link>Improvements${open > 0 ? ` (${open})` : ""}</a> · <a href="${escapeHtml(errorsHref)}" data-errors-link>Errors${errorCount24h ? ` (${errorCount24h})` : ""}</a> · <a href="${escapeHtml(measuresHref)}" data-measures-link>Measures</a> · <a href="${escapeHtml(flowsHref)}" data-flows-link>Flows</a></p>`,
    "</div>",
    "</div>",
  ].join("");
}

/** The project decisions, on no node: the one place an open decision
 * still shows its question outside the node panel. Nothing when there
 * is none. */
function projectDecisionsSection(
  openDecisions: Map<string, Decision[]>,
  owner: string,
  repo: string,
): string {
  const project = openDecisions.get("") ?? [];
  if (project.length === 0) return "";
  return [
    "<section data-summary>",
    '<p class="note">Project decisions, on no node:</p>',
    `<ul class="decisions project" data-decisions-of="">${project.map((d) => projectDecision(d, owner, repo)).join("")}</ul>`,
    "</section>",
  ].join("\n");
}

/** The control that moves the owner to the next node that needs them
 * (item 7 of P5-N001's note, via the specification's "The tree as the
 * organising form"): the script finds it by `data-next-attention` and
 * walks `li[data-node][data-attention]` in tree order
 * (../view/appScript.ts). Disabled when nothing needs the owner, so a
 * script-less page shows it inert rather than silently doing nothing
 * (D223 still requires the script for it to do anything at all). Kept
 * by this child (the specification's proposed layout keeps it; no
 * child retires it), above the tree, where "above the tree" moves
 * once C5 (search) lands. */
function nextAttentionControl(total: number): string {
  const label =
    total > 0 ? `Next node that needs you (${total})` : "Nothing needs you";
  return [
    '<p class="note" data-attention-control>',
    `<button type="button" data-next-attention${total === 0 ? " disabled" : ""}>${escapeHtml(label)}</button>`,
    "</p>",
  ].join("");
}

/** "Collapse all" (D476, node P5-N075, criterion 1): folds every
 * branch to the tree's top level in one click. `../view/appScript.ts`
 * closes every node's own `<details>` — the same thing a single
 * toggle does to its own children — and the next reload keeps that
 * fold the same way any other toggle does (D224), with no persistence
 * of its own here. Inert without the script, like every other control
 * in this row (D223). */
function collapseAllControl(): string {
  return '<button type="button" data-collapse-all>Collapse all</button>';
}

/** The row's own shown-of-total count (D476, node P5-N075, criterion
 * 2): rendered here from the page's own default fold
 * (`defaultShownCount`) so a script-less or first-paint page already
 * shows a number consistent with what is open; `../view/appScript.ts`
 * then keeps both figures current from the rendered rows' own
 * visibility on every fold, "Collapse all" and search change. */
function shownCountControl(shown: number, total: number): string {
  return `<p class="note" data-shown-count data-count-shown="${shown}" data-count-total="${total}">${shown} of ${total} shown</p>`;
}

/** The row above the tree (C5, "Search, and reach in two actions"):
 * the search box, filtering the tree as the owner types over a node's
 * title, identifier and outcome (../view/appScript.ts), beside the
 * "Next needing you" control this child keeps in place, "Collapse
 * all" and the shown-of-total count (both node P5-N075). */
function searchRow(total: number, shown: number, totalNodes: number): string {
  return [
    '<div class="search-row" data-search>',
    '<label class="visually-hidden" for="node-search-input">Search nodes by title, identifier or outcome</label>',
    '<input type="search" id="node-search-input" data-search-input placeholder="Search" aria-label="Search nodes by title, identifier or outcome">',
    nextAttentionControl(total),
    collapseAllControl(),
    shownCountControl(shown, totalNodes),
    "</div>",
  ].join("\n");
}

export function renderTreePage(
  read: StateAtPage,
  commit: PageCommit,
  projects: readonly Project[],
  mode: OpenMode = "owner",
  committed?: string,
  failedWatches: readonly FailedWatch[] = [],
  errorCount24h: number | null = null,
  deploymentWaits: readonly DeploymentWait[] = [],
): string {
  const title = read.state ? `Plan: ${read.state.project}` : "Plan";
  const selfPath = projectPath(commit.owner, commit.repo);
  const nowMs = Date.parse(commit.fetchedAt);
  if (read.state === null) {
    const body: string[] = [
      pageHeader(commit, selfPath),
      projectSelect(projects, commit),
      failedWatchesSection(failedWatches, commit),
      deploymentWaitsSection(deploymentWaits, commit, nowMs, true),
      sourceLine(commit, commit.sha),
      "<main>",
      `<h1>${escapeHtml(title)}</h1>`,
      problemsSection(read.findings),
      "</main>",
    ];
    return pageShell(title, body.join("\n"), { script: true });
  }
  // Hidden check nodes stay out of the tree; shown ones (failed or in
  // flight) sit under the node they verify.
  const shown = shownNodes(read.state);
  const state: State = { ...read.state, nodes: shown };
  const classes = classifyAll(state);
  const shownIds = new Set(shown.map((n) => n.id));
  const fullById = nodesById(read.state);
  const openDecisions = openDecisionsByNode(state, shownIds, fullById);
  const quasi = new Set(
    state.nodes
      .filter((n) => recentlyFinished(n, state, nowMs))
      .map((n) => n.id),
  );
  const questioned = new Set(
    state.nodes
      .filter((n) => recentlyFinishedKind(n, state, nowMs) === "questioned")
      .map((n) => n.id),
  );
  // Reuses the "needs you" mark and count for the node a standing
  // deployment wait's head commit matches (P5-N096 child B, D592):
  // derived here from the journal's open waits, beside the node's own
  // class — no addition to NodeClass, no state.json write.
  const waitingNodeIds = new Set(
    deploymentWaits
      .filter((w): w is typeof w & { node: string } => w.node !== null)
      .map((w) => w.node),
  );
  const totalAttention = state.nodes.filter((n) =>
    needsAttention(ownBelow(n, classes, openDecisions, quasi, waitingNodeIds)),
  ).length;
  const shownDefault = defaultShownCount(
    state,
    classes,
    openDecisions,
    quasi,
    mode,
    waitingNodeIds,
  );
  const body: string[] = [
    bandOne(state, classes, commit, projects, selfPath, waitingNodeIds),
    bandTwo(state, classes, nowMs, commit, errorCount24h),
    failedWatchesSection(failedWatches, commit),
    deploymentWaitsSection(deploymentWaits, commit, nowMs, true),
    '<main class="band3" data-band="work">',
    `<h1 class="visually-hidden">${escapeHtml(title)}</h1>`,
    committedLine(commit, committed, commit.sha),
    projectDecisionsSection(openDecisions, commit.owner, commit.repo),
    '<div class="split">',
    "<section data-plan>",
    searchRow(totalAttention, shownDefault, state.nodes.length),
    renderTree(
      state,
      classes,
      openDecisions,
      quasi,
      questioned,
      mode,
      commit,
      read.state,
      fullById,
      openTaskByNode(read.state),
      waitingNodeIds,
    ),
    searchIndexAttr(read.state, fullById),
    problemsSection(read.findings),
    "</section>",
    // The node panel (P5-N017, X1): the owner's queue (node P5-N068,
    // C6) until a node is selected, then filled by the script from
    // `data-panel-base` plus the selected id, in place of the
    // navigation `data-select` would otherwise follow; closing it
    // restores the queue (./appScript.ts's `closePanel`). The full
    // state, not the shown-only `state` above: a decision on a hidden
    // check node still names a real node to link to. `data-changed-
    // since-base` is the same scheme (X2) for the SHA the script
    // keeps in `localStorage` (D224).
    `<aside data-node-panel data-panel-base="${escapeHtml(nodePanelBasePath(commit.owner, commit.repo))}" data-changed-since-base="${escapeHtml(changedSinceBasePath(commit.owner, commit.repo))}">${renderOwnerQueue(read.state, deploymentWaits)}</aside>`,
    "</div>",
    "</main>",
  ];
  return pageShell(title, body.join("\n"), {
    script: true,
    bodyClass: "landing",
  });
}
