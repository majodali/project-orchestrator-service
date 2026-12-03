/**
 * The highlights panel (node P5-N052): the project's most recent
 * "how is the project progressing" account, at the top of a project's
 * tree, with when it was written and by which session — marked stale
 * past 24 hours — beside the figures the service computes itself at
 * each read, so they are never stale. The text is shown as text: no
 * markup in it is rendered (`escapeHtml`, never `richText`).
 */

import { nodesFinishedWithinDays, QUASI_STATUS_HOURS } from "../model/check.js";
import type { NodeClass } from "../model/check.js";
import type { State } from "../model/schema.js";
import { escapeHtml } from "./html.js";
import { claudeSessionUrl } from "./parts.js";

/** Past this many hours old, the highlights are marked stale: the same
 * window the view's own quasi-status uses (D222), so one constant
 * names "recent" everywhere in the view. */
const HIGHLIGHTS_STALE_HOURS = QUASI_STATUS_HOURS;

function agoText(atMs: number, nowMs: number): string {
  const minutes = Math.max(0, Math.round((nowMs - atMs) / 60_000));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

/** The session that wrote the highlights, linked when it names a
 * Claude session, otherwise shown as the plain text it was given
 * (mirrors how a task's own session is shown, ./taskPage.ts). */
function sessionLine(session: string): string {
  const url = claudeSessionUrl(session);
  return url
    ? `<a href="${escapeHtml(url)}">${escapeHtml(session)}</a>`
    : escapeHtml(session);
}

/** The figures the panel shows beside the text (criterion 3), reusing
 * the view's own node classes so "waiting on the owner" and "done"
 * mean exactly what the summary above the tree means by them (check
 * nodes count in no total, the same convention). */
function figures(
  state: State,
  classes: Map<string, NodeClass>,
  nowMs: number,
): string {
  const workNodes = state.nodes.filter((n) => n.kind !== "check");
  const total = workNodes.length;
  const done = workNodes.filter((n) => classes.get(n.id) === "done").length;
  const waitingOnOwner = workNodes.filter(
    (n) => classes.get(n.id) === "gated",
  ).length;
  const last24h = nodesFinishedWithinDays(state, nowMs, 1);
  const last7d = nodesFinishedWithinDays(state, nowMs, 7);
  const tasksOpen = state.tasks.filter((t) => t.status === "open").length;
  const decisionsOpen = state.decisions.filter((d) => d.chosen === null).length;
  const parts = [
    `${done} of ${total} work node${total === 1 ? "" : "s"} done`,
    `${last24h} finished in the last 24 hours`,
    `${last7d} finished in the last 7 days`,
    `${tasksOpen} task${tasksOpen === 1 ? "" : "s"} open`,
    `${decisionsOpen} decision${decisionsOpen === 1 ? "" : "s"} open`,
    `${waitingOnOwner} node${waitingOnOwner === 1 ? "" : "s"} waiting on the owner`,
  ];
  return `<p class="counts" data-highlights-figures>${parts.map(escapeHtml).join(" · ")}</p>`;
}

/** The panel at the top of a project's tree (criterion 2), or nothing
 * before the first `highlights_set`. */
export function renderHighlightsPanel(
  state: State,
  classes: Map<string, NodeClass>,
  nowMs: number,
): string {
  const h = state.highlights;
  if (!h) return "";
  const atMs = Date.parse(h.at);
  const stale =
    Number.isFinite(atMs) &&
    nowMs - atMs > HIGHLIGHTS_STALE_HOURS * 3600 * 1000;
  return [
    `<section class="highlights" data-highlights${stale ? " data-stale" : ""}>`,
    `<p class="pre" data-highlights-text>${escapeHtml(h.text)}</p>`,
    `<p class="note" data-highlights-meta>Written ${escapeHtml(agoText(atMs, nowMs))} by ${sessionLine(h.session)}${
      stale
        ? ' · <span class="badge c-blocked" data-highlights-stale>stale</span>'
        : ""
    }</p>`,
    figures(state, classes, nowMs),
    "</section>",
  ].join("");
}
