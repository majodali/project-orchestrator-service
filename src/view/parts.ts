/**
 * Small pieces the view's pages share: page paths, the class badge and
 * the pull request link. Kept apart so that the tree, node and task
 * pages import downward and never each other.
 */

import { NODE_CLASS_LABELS, type NodeClass } from "../model/check.js";
import type { LiveWatch } from "../watch/ledger.js";
import { describeCondition } from "../watch/schema.js";
import { escapeHtml, viewLink, type PageCommit } from "./html.js";
import { runIdsOf, type FailedWatch } from "./mergeWatchFailures.js";
import type { DeploymentWait } from "./deploymentWaits.js";

/** A project's own view paths live under this base (P2-N057, criterion
 * 2): `/view/<owner>/<repo>`. */
export function projectPath(owner: string, repo: string): string {
  return `/view/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

export function nodePagePath(owner: string, repo: string, id: string): string {
  return `${projectPath(owner, repo)}/node/${encodeURIComponent(id)}`;
}

export function taskPagePath(owner: string, repo: string, id: string): string {
  return `${projectPath(owner, repo)}/task/${encodeURIComponent(id)}`;
}

export function focusPostPath(owner: string, repo: string): string {
  return `${projectPath(owner, repo)}/focus`;
}

export function nodeAttentionPath(
  owner: string,
  repo: string,
  id: string,
): string {
  return `${projectPath(owner, repo)}/node/${encodeURIComponent(id)}/attention`;
}

/** The owner's one-click rating of a node's delivered value (P5-N121,
 * criterion 6). */
export function nodeValuePath(owner: string, repo: string, id: string): string {
  return `${projectPath(owner, repo)}/node/${encodeURIComponent(id)}/value`;
}

export function nodeRevertedPath(
  owner: string,
  repo: string,
  id: string,
): string {
  return `${projectPath(owner, repo)}/node/${encodeURIComponent(id)}/reverted`;
}

export function nodeOperationPath(
  owner: string,
  repo: string,
  id: string,
): string {
  return `${projectPath(owner, repo)}/node/${encodeURIComponent(id)}/operation`;
}

/** The "Fire again" button's own route (node P5-N100, criterion 4):
 * always under the panel node's own id — `id` — never the hidden
 * check child's, which carries no page of its own; the form names the
 * actual node and step to fire again as fields, below. */
export function nodeFireAgainPath(
  owner: string,
  repo: string,
  id: string,
): string {
  return `${projectPath(owner, repo)}/node/${encodeURIComponent(id)}/fire-again`;
}

/** One button that starts the `rerun-failed-run` operation (P2-N223,
 * C2) for one run: posts the operation's fixed name, the run's own
 * id and the run's own repository, no other field, to the node's own
 * operation route — never a free command. The run's repository is
 * the watch's own (`FailedWatch.repository`), not necessarily the
 * page's: a node's work can be in another repository than the
 * project whose page shows it, so the button must name the
 * repository the run actually belongs to or the rerun 404s there
 * (P2-N234 rework). Shown wherever a failing run's id is known: beside
 * the merge-watch-failed report (`failedWatchLine`, below) and beside
 * the decision P2-N080 opens for it (./actions.ts,
 * `decisionRerunForms`). */
function rerunFailedRunForm(
  owner: string,
  repo: string,
  nodeId: string,
  runId: string,
  repository: string,
): string {
  return [
    `<form class="operate" method="post" action="${escapeHtml(nodeOperationPath(owner, repo, nodeId))}" data-operation="rerun-failed-run" data-run="${escapeHtml(runId)}">`,
    `<input type="hidden" name="operation" value="rerun-failed-run">`,
    `<input type="hidden" name="runId" value="${escapeHtml(runId)}">`,
    `<input type="hidden" name="repository" value="${escapeHtml(repository)}">`,
    `<button type="submit">Rerun run ${escapeHtml(runId)}</button>`,
    "</form>",
  ].join("");
}

/** One `rerunFailedRunForm` per distinct run id (`runIdsOf`, below):
 * more than one when a push's failing checks span more than one
 * workflow run, every one of the same watch's own repository. */
export function rerunFailedRunForms(
  owner: string,
  repo: string,
  nodeId: string,
  runIds: readonly string[],
  repository: string,
): string {
  return runIds
    .map((runId) => rerunFailedRunForm(owner, repo, nodeId, runId, repository))
    .join("");
}

export function nodeHref(
  owner: string,
  repo: string,
  id: string,
  requestedRef: string | undefined,
): string {
  return viewLink(nodePagePath(owner, repo, id), requestedRef);
}

/** The node panel's call (P5-N017, X1), under the scheme D225
 * settles for every new `/view` call: `/<surface>/<owner>/<repo>/<resource>/<id>`.
 * The base, without an id, so the script can append one it already
 * has encoded. */
export function nodePanelBasePath(owner: string, repo: string): string {
  return `/view/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/api/node/`;
}

/** The nodes changed since a SHA, under the same scheme (node
 * P5-N019, X2): the base, without a SHA, so the script can append the
 * one it kept in `localStorage` (D224). */
export function changedSinceBasePath(owner: string, repo: string): string {
  return `/view/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/api/changed-since/`;
}

/** The tree served as data (node P5-N020, X3): the full path, since
 * this call takes no id, unlike the two bases above. */
export function treeSkeletonPath(owner: string, repo: string): string {
  return `/view/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/api/tree`;
}

/** The badge's short text; the full label is its title. */
const BADGE_TEXT: Readonly<Record<NodeClass, string>> = {
  gated: "waiting on the owner",
  blocked: "blocked",
  "in-flight": "in flight",
  "in-progress": "in progress",
  waiting: "waiting on a dependency",
  actionable: "ready",
  paused: "paused above",
  done: "done",
  parked: "parked",
};

/** The badge naming a node's class, with the full label as its title. */
export function classBadge(cls: NodeClass): string {
  return `<span class="badge c-${cls}" data-class="${cls}" title="${escapeHtml(NODE_CLASS_LABELS[cls])}">${escapeHtml(BADGE_TEXT[cls])}</span>`;
}

/**
 * The page's one status vocabulary (node P5-N064, C2; the
 * specification's "Nine classes, six marks", D438): six marks, each
 * one colour and one glyph with an accessible name equal to the
 * mark's own word. `GUTTER_MARK_ORDER` is the table's fixed order,
 * for a later child's children's bar (C3) to sit its segments in.
 */
export const GUTTER_MARK_ORDER = [
  "needs you",
  "blocked",
  "running",
  "ready",
  "waiting",
  "done",
] as const;
export type GutterMark = (typeof GUTTER_MARK_ORDER)[number];

const GUTTER_MARK_GLYPH: Readonly<Record<GutterMark, string>> = {
  "needs you": "■",
  blocked: "✕",
  running: "●",
  ready: "○",
  waiting: "–",
  done: "✓",
};

/** The nine `NodeClass` values mapped to the six marks: `in-progress`
 * (its children's bar carries it instead) and `parked` (hidden until
 * the parked filter is on) carry none. Exported for the children's
 * bar (node P5-N065, C3), which maps each descendant's class the same
 * way before counting it into the bar's six segments. */
export function markForClass(cls: NodeClass): GutterMark | null {
  switch (cls) {
    case "gated":
      return "needs you";
    case "blocked":
      return "blocked";
    case "in-flight":
      return "running";
    case "actionable":
      return "ready";
    case "waiting":
    case "paused":
      return "waiting";
    case "done":
      return "done";
    case "in-progress":
    case "parked":
      return null;
  }
}

/** The gutter mark for a tree row (the specification's "The contract
 * in the page": `data-mark="<status>"`): a glyph only, its accessible
 * name the mark's own word, equal to the status label (criterion 2).
 * Empty for `in-progress` and `parked` (criterion 3): the row carries
 * no mark. */
export function gutterMark(cls: NodeClass): string {
  const mark = markForClass(cls);
  if (mark === null) return "";
  const slug = mark.replace(" ", "-");
  return `<span class="mark m-${slug}" data-mark="${mark}" role="img" aria-label="${escapeHtml(mark)}" title="${escapeHtml(mark)}">${GUTTER_MARK_GLYPH[mark]}</span>`;
}

/** The children's bar's accessible name (node P5-N065, C3, criterion
 * 3): the six counts in words, in `GUTTER_MARK_ORDER`, so it answers
 * "is the parent's outcome close" even read with no screen. */
function barAccessibleName(
  byMark: Readonly<Record<GutterMark, number>>,
): string {
  return GUTTER_MARK_ORDER.map((mark) => `${byMark[mark]} ${mark}`).join(", ");
}

/** The bar's own coordinate space: an SVG `viewBox`, not a CSS
 * percentage, sizes each segment (see `childrenBar` below). */
const BAR_UNITS = 1000;

/** A node's children's bar (node P5-N065, C3; the specification's "The
 * children's bar"): one row of segments, the six colours in
 * `GUTTER_MARK_ORDER`, each width proportional to that status's count
 * over the node's descendants (criterion 1). Built as an inline SVG,
 * not a `<div>` sized by inline `style="width:…"`: the page's
 * Content-Security-Policy (`style-src 'sha256-…'`, no
 * `unsafe-inline`/`unsafe-hashes`, ./html.ts's `viewSecurityHeaders`)
 * blocks every inline `style` attribute from taking visual effect, so
 * a `<rect>`'s plain `x`/`width` attributes carry the proportion
 * instead — SVG presentation attributes, which that policy does not
 * govern. The segment reuses the gutter mark's own colour class,
 * `fill:currentColor` (the stylesheet below) picking up the `color`
 * `.m-<slug>` already sets (criterion 3, same order). `role="img"`
 * carries the one accessible name a screen reader needs (criterion
 * 3); `data-bar` marks the row as carrying one. Called only when the
 * node has at least one descendant — "No descendants, no bar" — so a
 * leaf's row never gets this far. */
export function childrenBar(
  byMark: Readonly<Record<GutterMark, number>>,
): string {
  const total = GUTTER_MARK_ORDER.reduce((sum, mark) => sum + byMark[mark], 0);
  let x = 0;
  const segs = GUTTER_MARK_ORDER.map((mark) => {
    const width = total > 0 ? (byMark[mark] / total) * BAR_UNITS : 0;
    const slug = mark.replace(" ", "-");
    const rect = `<rect class="seg m-${slug}" data-seg="${mark}" x="${x}" width="${width}" height="${BAR_UNITS / 10}"></rect>`;
    x += width;
    return rect;
  }).join("");
  return `<svg class="bar" data-bar viewBox="0 0 ${BAR_UNITS} ${BAR_UNITS / 10}" preserveAspectRatio="none" role="img" aria-label="${escapeHtml(barAccessibleName(byMark))}">${segs}</svg>`;
}

/** A GitHub pull request link from `owner/repo#number`, or null. */
export function pullRequestUrl(pr: string): string | null {
  const m = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(pr);
  return m ? `https://github.com/${m[1]}/${m[2]}/pull/${m[3]}` : null;
}

/** A `session_…` identifier found anywhere in a task's recorded
 * session, bare or inside a URL with or without its scheme (the
 * journal carries all three forms). */
const CLAUDE_SESSION_ID = /session_[A-Za-z0-9]+/;

/** The canonical link for a task's session when it names a Claude
 * session (X7, docs/specs/p5-n003-view-target-form.md), or null when
 * it is some other free text. */
export function claudeSessionUrl(session: string): string | null {
  const m = CLAUDE_SESSION_ID.exec(session);
  return m ? `https://claude.ai/code/${m[0]}` : null;
}

/** A task's own session, linked when it names a Claude session, empty
 * when the task carries none (X7; node P5-N089, criterion 2): the
 * rendering `src/view/nodePage.ts`'s task rows and
 * `src/view/taskPage.ts`'s session field already used, shared here so
 * the panel's task rows (`src/view/nodePanel.ts`) carry it too — a
 * session a scheduled task fired names a Claude session the same way
 * one a person started does, so no special case is needed for it. */
export function taskSessionCell(session: string | null): string {
  if (!session) return "";
  const url = claudeSessionUrl(session);
  return url
    ? `<a href="${escapeHtml(url)}">${escapeHtml(session)}</a>`
    : escapeHtml(session);
}

/** The journal's `session` for a write made in the view itself
 * (./routes.ts), rather than by a Claude session. */
export const VIEW_SESSION = "the owner, in the view";

/** A session's kind, in place of its raw identifier (P5-N052,
 * criterion 2): the owner acting directly in the view; a Claude
 * session, linked when it names one; or, naming neither, the text it
 * was given, already a description on its own (e.g. "claude-code"). */
export function sessionKindLine(session: string): string {
  if (session === VIEW_SESSION) return escapeHtml(VIEW_SESSION);
  const url = claudeSessionUrl(session);
  return url
    ? `<a href="${escapeHtml(url)}">a Claude session</a>`
    : escapeHtml(session);
}

/** A failing check's `details_url` names an Actions job,
 * `.../actions/runs/<run>/job/<job>` (docs/backlog.md's own captured
 * example); the run's own page — where its job summary lives,
 * including the stack's last failure in plain words (node P2-N235,
 * criterion 4) — is that URL with the `/job/<job>` suffix dropped.
 * `null` when a failing check carries no `details_url`, or it is not
 * shaped this way. */
function runSummaryUrl(detailsUrl: string | null): string | null {
  if (detailsUrl === null) return null;
  const m =
    /^(https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/\d+)\/job\/\d+\/?$/.exec(
      detailsUrl,
    );
  return m ? m[1]! : null;
}

/** The distinct Actions runs behind a failed watch's failing checks,
 * each named by its run number and linked to its own summary page
 * (criterion 5 of node P2-N235's node, C3 of docs/specs/p2-n223-aws-
 * operations.md): derived from `details_url` alone, never a second
 * GitHub call. */
function failedWatchRuns(
  failing: FailedWatch["failing"],
): { id: string; url: string }[] {
  const seen = new Map<string, string>();
  for (const f of failing) {
    const url = runSummaryUrl(f.detailsUrl);
    if (url === null) continue;
    const id = url.split("/").pop()!;
    if (!seen.has(id)) seen.set(id, url);
  }
  return [...seen].map(([id, url]) => ({ id, url }));
}

/** One open `merge-watch-failed` report: the repository, the short
 * commit, each failing check named and linked, the run that check
 * belongs to (named and linked to its own summary), and the node that
 * merge completed (P2-N080, C2, criterion 1; P2-N235, criterion 5). */
function failedWatchLine(
  w: FailedWatch,
  commit: PageCommit,
  newTab: boolean,
): string {
  const attrs = newTab ? ' target="_blank" rel="noopener"' : "";
  const failing =
    w.failing.length === 0
      ? "no failing check named"
      : w.failing
          .map((f) =>
            f.detailsUrl
              ? `<a href="${escapeHtml(f.detailsUrl)}"${attrs}>${escapeHtml(f.name)}</a>`
              : escapeHtml(f.name),
          )
          .join(", ");
  const runs = failedWatchRuns(w.failing)
    .map(
      (r) =>
        `<a href="${escapeHtml(r.url)}"${attrs}>run #${escapeHtml(r.id)}</a>`,
    )
    .join(", ");
  const runPart = runs === "" ? "" : `, ${runs}`;
  const rerun = rerunFailedRunForms(
    commit.owner,
    commit.repo,
    w.node,
    runIdsOf(w),
    w.repository,
  );
  return `<li data-merge-watch-failed="${escapeHtml(w.decision)}"><code>${escapeHtml(w.repository)}</code>@<code>${escapeHtml(w.sha.slice(0, 7))}</code>: <span class="checks-failing">${failing}</span>${runPart}, node <a href="${escapeHtml(nodeHref(commit.owner, commit.repo, w.node, commit.requestedRef))}">${escapeHtml(w.node)}</a>${rerun}</li>`;
}

/** Every open `merge-watch-failed` report beside the commit-check line
 * (P2-N080, C2, criteria 1 and 2): nothing when there is none. */
export function failedWatchesSection(
  watches: readonly FailedWatch[],
  commit: PageCommit,
  newTab = false,
): string {
  if (watches.length === 0) return "";
  return [
    '<section class="merge-watch-failed" data-merge-watch-failures>',
    "<h2>Failed post-merge checks</h2>",
    '<ul class="plain">',
    ...watches.map((w) => failedWatchLine(w, commit, newTab)),
    "</ul>",
    "</section>",
  ].join("\n");
}

/** "How long it has waited" (specification of P5-N096, child A
 * criterion 4): whole minutes under an hour, whole hours and minutes
 * under a day, whole days and hours beyond that — never seconds, a
 * deployment wait being the one thing on this page measured in
 * hours, not moments. */
function waitDuration(sinceIso: string, nowMs: number): string {
  const minutes = Math.max(
    0,
    Math.floor((nowMs - Date.parse(sinceIso)) / 60_000),
  );
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  if (hours < 24) return `${hours}h${restMinutes}m`;
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return `${days}d${restHours}h`;
}

/** One open deployment wait (specification of P5-N096, child A
 * criteria 4 and 14): the repository, the workflow, the environment,
 * the head commit, how long it has waited, a link to the run's own
 * page, and, where a `merge-watch` line names it, the node that merge
 * completed. */
function deploymentWaitLine(
  w: DeploymentWait,
  commit: PageCommit,
  nowMs: number,
  newTab: boolean,
): string {
  const attrs = newTab ? ' target="_blank" rel="noopener"' : "";
  const nodePart =
    w.node === null
      ? ""
      : `, node <a href="${escapeHtml(nodeHref(commit.owner, commit.repo, w.node, commit.requestedRef))}">${escapeHtml(w.node)}</a>`;
  return `<li data-deployment-wait="${escapeHtml(w.repository)}#${escapeHtml(w.runId)}"><code>${escapeHtml(w.repository)}</code> workflow <code>${escapeHtml(w.workflow)}</code>, environment <code>${escapeHtml(w.environment)}</code>, commit <code>${escapeHtml(w.sha.slice(0, 7))}</code>, waiting ${escapeHtml(waitDuration(w.since, nowMs))}${nodePart}: <a href="${escapeHtml(w.url)}"${attrs}>review the run</a></li>`;
}

/** Every open deployment wait, beside the commit-check line
 * (specification of P5-N096, child A criteria 4 and 12): nothing when
 * there is none, as the failed-checks section is. */
export function deploymentWaitsSection(
  waits: readonly DeploymentWait[],
  commit: PageCommit,
  nowMs: number,
  newTab = false,
): string {
  if (waits.length === 0) return "";
  return [
    '<section class="deployment-wait" data-deployment-waits>',
    "<h2>Deployments waiting for your approval</h2>",
    '<ul class="plain">',
    ...waits.map((w) => deploymentWaitLine(w, commit, nowMs, newTab)),
    "</ul>",
    "</section>",
  ].join("\n");
}

/** One live watch, as a node's page lists it (P5-N043, criterion 11):
 * who set it, when, why, when it expires and the mailbox it would
 * wake. */
function liveWatchLine(w: LiveWatch): string {
  return `<li data-watch="${escapeHtml(w.id)}"><code>${escapeHtml(w.id)}</code> ${escapeHtml(describeCondition(w.condition))} — ${escapeHtml(w.reason)} (set ${escapeHtml(w.setAt)} by ${escapeHtml(w.session)}, expires ${escapeHtml(w.expiresAt)}, wakes <code>${escapeHtml(w.mailbox)}</code>)</li>`;
}

/** A node's own live watches (P5-N043, criterion 11): nothing when
 * there is none. */
export function liveWatchesSection(watches: readonly LiveWatch[]): string {
  if (watches.length === 0) return "";
  return [
    '<section class="watches" data-watches>',
    "<h2>Watches</h2>",
    '<ul class="plain">',
    ...watches.map((w) => liveWatchLine(w)),
    "</ul>",
    "</section>",
  ].join("\n");
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** How long ago `sinceIso` was, as of `nowIso`, in the coarsest unit
 * that reads as at least one: minutes under an hour, hours under a
 * day, days otherwise (nodePanel.ts's own criterion 3, now shared
 * with nodePage.ts's deadline row, P2-N272). */
export function elapsedSince(sinceIso: string, nowIso: string): string {
  const ms = Math.max(0, Date.parse(nowIso) - Date.parse(sinceIso));
  const [n, unit] =
    ms < HOUR_MS
      ? [Math.max(1, Math.round(ms / MINUTE_MS)), "minute"]
      : ms < DAY_MS
        ? [Math.max(1, Math.round(ms / HOUR_MS)), "hour"]
        : [Math.max(1, Math.round(ms / DAY_MS)), "day"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

/** One of a node's pull requests, as the panel shows it and the
 * `accept-review` action warns from it (P5-N036): built in
 * ./routes.ts from the App's own read (../planRegister/pullRequestDetails.ts),
 * kept to just what rendering needs so neither the panel nor the
 * actions module needs to import that reader's shape. */
export interface PullRequestPanelInfo {
  ref: string;
  /** Non-null when this pull request's state could not be read: why,
   * and nothing else here is meaningful. */
  reason: string | null;
  open: boolean;
  merged: boolean;
  /** Non-null when it cannot be merged now, in words; null when it
   * can, or when `merged` is already true. */
  blockedWhy: string | null;
  checks: { name: string; conclusion: string | null }[];
}
