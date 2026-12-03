/**
 * The tree page, `GET /view` (the rebuild plan, milestone 2, as the
 * owner directed on 2026-11-10; the three lists ahead of the tree
 * removed at node P5-N019, X2 of the specification of P5-N003). The
 * plan hierarchy is the primary view: every node in its tree, read in
 * the context of its parent and siblings. What needs attention shows
 * in that context, not in lists:
 *
 * - every node's own badge names its class (./parts.ts, `classBadge`),
 *   and a node that finished recently carries D222's quasi-status
 *   beside it, derived from a task's closed timestamp or the node's
 *   own `done` date, not a stage and gating nothing
 *   (`recentlyFinished`, ../model/check.ts); one whose own task closed
 *   `needs-judgment` or `blocked`, or whose verification closed
 *   `blocked`, carries it more strongly than one that simply advanced
 *   (`recentlyFinishedKind`, the specification's "Nodes worked on
 *   unattended, and rework");
 * - a node changed since the SHA the owner last had open, kept in the
 *   browser's `localStorage` (D224), is marked too: the script compares
 *   against `data-changed-since-base` plus that SHA
 *   (`changedNodesSince`, ../model/check.ts; ../view/appScript.ts);
 * - a node waiting on the owner (a hold, or a ready node whose start
 *   needs approval) is marked, and every ancestor carries a count for
 *   each of four statuses below it: waiting on the owner, ready,
 *   in flight and recently finished;
 * - the paths to those nodes are unfolded on load, and everything
 *   else is folded, roots included, so a large plan opens small;
 * - a control moves the owner to the next node that needs them, in
 *   tree order, unfolding the path to it and opening its panel without
 *   a navigation (the script takes this over, ../view/appScript.ts;
 *   without it the control does nothing, the same as any other
 *   script-only affordance since D223);
 * - open decisions sit under the node they belong to;
 * - `?open=` picks what is unfolded: `owner` (the default), `active`
 *   (also in flight), `all`, or `roots`. This rendering is always the
 *   server's; with no script running, it is the final word. With the
 *   script running and no `?open=` of its own, a fold state the owner
 *   left in `localStorage` overlays it on load, and every toggle of a
 *   node's own `<details>` updates it, so a plain reload keeps what
 *   the owner had open (node P5-N020, X3 of the specification; D224).
 *

 * "Ready" is not a category of its own: a ready node starts
 * automatically unless its `start` is `approve`, and then it waits on
 * the owner.
 */

import {
  attentionReason,
  childrenOf,
  classifyAll,
  nodesById,
  pausedBy,
  recentlyFinished,
  recentlyFinishedKind,
  shownNodes,
  type Finding,
  type NodeClass,
} from "../model/check.js";
import type { Decision, Node, State } from "../model/schema.js";
import type { Project } from "../projects.js";
import { committedLine, decisionForm } from "./actions.js";
import { renderHighlightsPanel } from "./highlightsPanel.js";
import type { PageCommit } from "./html.js";
import {
  escapeHtml,
  pageHeader,
  pageShell,
  projectSelect,
  richText,
  sourceLine,
} from "./html.js";
import {
  changedSinceBasePath,
  classBadge,
  failedWatchesSection,
  nodeHref,
  nodePanelBasePath,
  projectPath,
  treeSkeletonPath,
} from "./parts.js";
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

/** An open decision under its node: the question, the default, and a
 * link to the node page, where the form that closes it is. */
function decisionLine(d: Decision, commit: PageCommit): string {
  const dflt = d.default
    ? ` <span class="note">Default: ${richSpan(d.default)}</span>`
    : "";
  const answer =
    d.node === null
      ? ""
      : ` <a href="${escapeHtml(nodeHref(commit.owner, commit.repo, d.node, commit.requestedRef))}#${escapeHtml(d.id)}">answer</a>`;
  return `<li data-open-decision="${escapeHtml(d.id)}"><span class="id">${escapeHtml(d.id)}</span> ${richSpan(d.question)}${dflt}${answer}</li>`;
}

/** A project decision, on no node, with the form that closes it. */
function projectDecision(d: Decision, owner: string, repo: string): string {
  const dflt = d.default
    ? ` <span class="note">Default: ${richSpan(d.default)}</span>`
    : "";
  return `<li id="${escapeHtml(d.id)}" data-open-decision="${escapeHtml(d.id)}"><span class="id">${escapeHtml(d.id)}</span> ${richSpan(d.question)}${dflt}${decisionForm(d, owner, repo)}</li>`;
}

/** Counts over a node's subtree, the node itself included: the four
 * statuses the removed lists stood for ("Needs you" is `owner` plus
 * `decisions`, "Ready" is `actionable`, "Running" is `inFlight`, "Just
 * finished" is `quasi`, D222). Exported for the tree skeleton
 * (node P5-N020, X3 of the specification of P5-N003), which carries
 * the same per-node counts without the tree's own markup. */
export interface Below {
  owner: number;
  inFlight: number;
  decisions: number;
  actionable: number;
  quasi: number;
}

/** One node's own counts, itself only, no subtree. */
export function ownBelow(
  n: Node,
  classes: Map<string, NodeClass>,
  openDecisions: Map<string, Decision[]>,
  quasi: Set<string>,
): Below {
  const cls = classes.get(n.id);
  return {
    owner: cls === "gated" ? 1 : 0,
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
): Map<string, Below> {
  const children = childrenOf(state);
  const out = new Map<string, Below>();
  const visit = (n: Node): Below => {
    const own = ownBelow(n, classes, openDecisions, quasi);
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

function flags(b: Below, own: Below): string {
  const parts: string[] = [];
  const belowOwner = b.owner - own.owner + (b.decisions - own.decisions);
  if (belowOwner > 0) {
    parts.push(
      `<span class="flag f-owner" data-below-owner="${belowOwner}">${belowOwner} waiting on you below</span>`,
    );
  }
  const belowFlight = b.inFlight - own.inFlight;
  if (belowFlight > 0) {
    parts.push(
      `<span class="flag f-flight" data-below-flight="${belowFlight}">${belowFlight} in flight below</span>`,
    );
  }
  const belowReady = b.actionable - own.actionable;
  if (belowReady > 0) {
    parts.push(
      `<span class="flag f-ready" data-below-ready="${belowReady}">${belowReady} ready below</span>`,
    );
  }
  const belowQuasi = b.quasi - own.quasi;
  if (belowQuasi > 0) {
    parts.push(
      `<span class="flag f-quasi" data-below-quasi="${belowQuasi}">${belowQuasi} recently finished below</span>`,
    );
  }
  return parts.join(" ");
}

function treeRow(
  n: Node,
  cls: NodeClass,
  below: Below,
  own: Below,
  decisions: Decision[],
  commit: PageCommit,
  pausedAbove: Node | undefined,
  questioned: boolean,
): string {
  const attention =
    cls === "gated"
      ? `<span class="hold pre" data-hold>${richText(attentionReason(n))}</span>`
      : cls === "blocked"
        ? `<span class="hold pre" data-hold>blocked: ${richText(n.hold!.reason)}</span>`
        : "";
  const paused =
    cls === "paused" && pausedAbove
      ? `<span class="note" data-paused-by="${escapeHtml(pausedAbove.id)}">paused by ${escapeHtml(pausedAbove.title)} (${escapeHtml(pausedAbove.id)}), ${pausedAbove.stage === "parked" ? "parked" : "held"}</span>`
      : "";
  const stage =
    n.stage === "done" && n.done
      ? ` <span class="stage">done ${escapeHtml(n.done)}</span>`
      : ` <span class="stage">[${escapeHtml(n.stage)}]</span>`;
  const outcome = n.outcome
    ? `<span class="row-outcome" data-outcome>${escapeHtml(n.outcome)}</span>`
    : "";
  const list =
    decisions.length > 0
      ? `<ul class="decisions" data-decisions-of="${escapeHtml(n.id)}">${decisions.map((d) => decisionLine(d, commit)).join("")}</ul>`
      : "";
  const kind =
    n.kind === "check"
      ? '<span class="kind" data-kind="check">check</span> '
      : "";
  const quasi =
    own.quasi > 0
      ? questioned
        ? `<span class="flag f-quasi f-quasi-strong" data-quasi data-quasi-strong>needs a look</span>`
        : `<span class="flag f-quasi" data-quasi>recently finished</span>`
      : "";
  return `${classBadge(cls)} ${quasi} ${kind}${titleLink(n, commit)}${stage} ${flags(below, own)}${outcome}${attention}${paused}${list}`;
}

/** The ids of `n.after` that have a row of their own in this tree
 * (P5-N023, X6): a hidden check node can be named in `after` but
 * carries no row to highlight. */
function shownAfter(n: Node, byId: Map<string, Node>): string[] {
  return n.after.filter((id) => byId.has(id));
}

function renderTree(
  state: State,
  classes: Map<string, NodeClass>,
  openDecisions: Map<string, Decision[]>,
  quasi: Set<string>,
  questioned: Set<string>,
  mode: OpenMode,
  commit: PageCommit,
): string {
  const children = childrenOf(state);
  const byId = nodesById(state);
  const below = countBelow(state, classes, openDecisions, quasi);
  const isOpen = (n: Node, depth: number): boolean => {
    if (mode === "all") return true;
    if (mode === "roots") return depth === 0;
    const b = below.get(n.id)!;
    if (needsAttention(b)) return true;
    return mode === "active" && b.inFlight > 0;
  };
  const visit = (n: Node, depth: number): string => {
    const kids = children.get(n.id) ?? [];
    const cls = classes.get(n.id)!;
    const b = below.get(n.id)!;
    const own = ownBelow(n, classes, openDecisions, quasi);
    const attention = needsAttention(own) ? " attention" : "";
    // Found in tree order by the "next" control (../view/appScript.ts),
    // which needs no other field: the row's own status already says
    // why.
    const attentionAttr = needsAttention(own) ? " data-attention" : "";
    const row = treeRow(
      n,
      cls,
      b,
      own,
      openDecisions.get(n.id) ?? [],
      commit,
      pausedBy(n, byId),
      questioned.has(n.id),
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
    if (kids.length === 0) {
      return `<li data-node="${escapeHtml(n.id)}"${attentionAttr}${afterAttr}><div class="leaf${attention}">${row}</div></li>`;
    }
    const open = isOpen(n, depth) ? " open" : "";
    return [
      `<li data-node="${escapeHtml(n.id)}"${attentionAttr}${afterAttr}><details${open}><summary class="${attention.trim()}">${row}</summary>`,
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
    // this project's own view base, so the script can build the mode
    // links and scope its `localStorage` keys without a project
    // argument of its own.
    `<ul class="tree" data-tree data-tree-base="${escapeHtml(treeSkeletonPath(commit.owner, commit.repo))}" data-project-path="${escapeHtml(projectPath(commit.owner, commit.repo))}">`,
    ...state.nodes.filter((n) => n.parent === null).map((n) => visit(n, 0)),
    "</ul>",
  ].join("\n");
}

function modeLinks(mode: OpenMode, commit: PageCommit): string {
  const labels: Record<OpenMode, string> = {
    owner: "waiting on you",
    active: "waiting on you and in flight",
    all: "everything",
    roots: "roots only",
  };
  const base = projectPath(commit.owner, commit.repo);
  const parts = OPEN_MODES.map((m) => {
    const params = new URLSearchParams();
    if (commit.requestedRef !== undefined)
      params.set("ref", commit.requestedRef);
    if (m !== "owner") params.set("open", m);
    const query = params.toString();
    const href = query ? `${base}?${query}` : base;
    return m === mode
      ? `<strong data-open-mode="${m}">${labels[m]}</strong>`
      : `<a data-open-mode="${m}" href="${escapeHtml(href)}">${labels[m]}</a>`;
  });
  return `<p class="note" data-unfold>Unfolded: ${parts.join(" · ")}</p>`;
}

function summary(
  state: State,
  classes: Map<string, NodeClass>,
  openDecisions: Map<string, Decision[]>,
  owner: string,
  repo: string,
): string {
  // Counts are over the work nodes: check nodes count in no total.
  const count = (c: NodeClass): number =>
    state.nodes.filter((n) => n.kind !== "check" && classes.get(n.id) === c)
      .length;
  const total = state.nodes.filter((n) => n.kind !== "check").length;
  const decisions = state.decisions.filter((d) => d.chosen === null).length;
  const waitingOnOwner = count("gated");
  const parts = [
    `<span data-count-owner="${waitingOnOwner}">${waitingOnOwner} node${waitingOnOwner === 1 ? "" : "s"} waiting on you</span>`,
    `<span data-count-decisions="${decisions}">${decisions} open decision${decisions === 1 ? "" : "s"}</span>`,
    `<span data-count-ready="${count("actionable")}">${count("actionable")} ready to start</span>`,
    `<span data-count-flight="${count("in-flight")}">${count("in-flight")} in flight</span>`,
    `<span data-count-waiting="${count("waiting")}">${count("waiting")} waiting on a dependency</span>`,
    `<span data-count-blocked="${count("blocked")}">${count("blocked")} blocked</span>`,
    `<span data-count-done="${count("done")}">${count("done")} of ${total} done</span>`,
  ];
  const project = openDecisions.get("") ?? [];
  const projectList =
    project.length > 0
      ? `<p class="note">Project decisions, on no node:</p><ul class="decisions project" data-decisions-of="">${project.map((d) => projectDecision(d, owner, repo)).join("")}</ul>`
      : "";
  return `<section data-summary><p class="counts">${parts.join(" · ")}</p>${projectList}</section>`;
}

/** The control that moves the owner to the next node that needs them
 * (item 7 of P5-N001's note, via the specification's "The tree as the
 * organising form"): the script finds it by `data-next-attention` and
 * walks `li[data-node][data-attention]` in tree order
 * (../view/appScript.ts). Disabled when nothing needs the owner, so a
 * script-less page shows it inert rather than silently doing nothing
 * (D223 still requires the script for it to do anything at all). */
function nextAttentionControl(total: number): string {
  const label =
    total > 0 ? `Next node that needs you (${total})` : "Nothing needs you";
  return [
    '<p class="note" data-attention-control>',
    `<button type="button" data-next-attention${total === 0 ? " disabled" : ""}>${escapeHtml(label)}</button>`,
    "</p>",
  ].join("");
}

function legend(): string {
  const order: NodeClass[] = [
    "gated",
    "blocked",
    "in-flight",
    "in-progress",
    "waiting",
    "actionable",
    "paused",
    "done",
    "parked",
  ];
  return `<ul class="legend">${order.map((c) => `<li>${classBadge(c)}</li>`).join("")}</ul>`;
}

export function renderTreePage(
  read: StateAtPage,
  commit: PageCommit,
  projects: readonly Project[],
  mode: OpenMode = "owner",
  committed?: string,
  failedWatches: readonly FailedWatch[] = [],
): string {
  const title = read.state ? `Plan: ${read.state.project}` : "Plan";
  const body: string[] = [
    pageHeader(commit, projectPath(commit.owner, commit.repo)),
    projectSelect(projects, commit),
    failedWatchesSection(failedWatches, commit),
    sourceLine(commit, commit.sha),
    "<main>",
  ];
  if (read.state === null) {
    body.push(
      `<h1>${escapeHtml(title)}</h1>`,
      problemsSection(read.findings),
      "</main>",
    );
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
  const nowMs = Date.parse(commit.fetchedAt);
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
  const totalAttention = state.nodes.filter((n) =>
    needsAttention(ownBelow(n, classes, openDecisions, quasi)),
  ).length;
  body.push(
    `<h1>${escapeHtml(title)}</h1>`,
    committedLine(commit, committed, commit.sha),
    renderHighlightsPanel(state, classes, nowMs),
    summary(state, classes, openDecisions, commit.owner, commit.repo),
    '<div class="split">',
    "<section data-plan>",
    modeLinks(mode, commit),
    nextAttentionControl(totalAttention),
    legend(),
    renderTree(state, classes, openDecisions, quasi, questioned, mode, commit),
    "</section>",
    // The node panel (P5-N017, X1): empty and hidden until a node is
    // selected, then filled by the script from `data-panel-base` plus
    // the selected id, in place of the navigation `data-select` would
    // otherwise follow. `data-changed-since-base` is the same scheme
    // (X2) for the SHA the script keeps in `localStorage` (D224).
    `<aside data-node-panel hidden data-panel-base="${escapeHtml(nodePanelBasePath(commit.owner, commit.repo))}" data-changed-since-base="${escapeHtml(changedSinceBasePath(commit.owner, commit.repo))}"></aside>`,
    "</div>",
    problemsSection(read.findings),
    "</main>",
  );
  return pageShell(title, body.join("\n"), { script: true });
}
