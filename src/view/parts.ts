/**
 * Small pieces the view's pages share: page paths, the class badge and
 * the pull request link. Kept apart so that the tree, node and task
 * pages import downward and never each other.
 */

import { NODE_CLASS_LABELS, type NodeClass } from "../model/check.js";
import { escapeHtml, viewLink } from "./html.js";

export function nodePagePath(id: string): string {
  return `/view/node/${encodeURIComponent(id)}`;
}

export function taskPagePath(id: string): string {
  return `/view/task/${encodeURIComponent(id)}`;
}

export function nodeHref(id: string, requestedRef: string | undefined): string {
  return viewLink(nodePagePath(id), requestedRef);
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
