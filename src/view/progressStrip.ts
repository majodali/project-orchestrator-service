/**
 * The progress and velocity strip (node P5-N066, C4 of the view's
 * redesign, P5-N050): band 2's left and middle, beside the highlights
 * panel (P5-N052, band 2's right-hand two lines, D439). Every figure
 * is computed from the state the view already holds
 * (docs/specs/p5-n050-view-redesign.md, "Where each figure comes
 * from"); none adds a call [the target
 * form](../../docs/specs/p5-n003-view-target-form.md) does not
 * already name. Nodes done before the service recorded dates carry no
 * `done` date; the velocity figures and the chart count only nodes
 * with one, and say so.
 */

import {
  nodesDoneByLine,
  nodesDonePerDay,
  nodesFinishedWithinDays,
  tasksClosedWithinDays,
  type NodeClass,
} from "../model/check.js";
import type { State } from "../model/schema.js";
import { escapeHtml } from "./html.js";

const CHART_DAYS = 14;

function percent(done: number, total: number): string {
  return total === 0 ? "0%" : `${Math.round((done / total) * 100)}%`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** Left: the done-against-total count, the percentage, and the same
 * per plan line (criterion 1). */
function progressTotal(state: State, classes: Map<string, NodeClass>): string {
  const workNodes = state.nodes.filter((n) => n.kind !== "check");
  const total = workNodes.length;
  const done = workNodes.filter((n) => classes.get(n.id) === "done").length;
  const lines = nodesDoneByLine(state, classes);
  const lineItems = lines
    .map(
      (l) =>
        `<li data-line-progress="${escapeHtml(l.line)}">${escapeHtml(l.line)} ${l.done}/${l.total} (${percent(l.done, l.total)})</li>`,
    )
    .join("");
  return [
    '<div class="progress-left">',
    `<p data-progress-total>${done} of ${total} done (${percent(done, total)})</p>`,
    lines.length > 0 ? `<ul class="lines">${lineItems}</ul>` : "",
    "</div>",
  ].join("");
}

/** Middle, the text: nodes done today and in 7 days, tasks closed in
 * 24 hours (criterion 2), and the chart's own caveat (criterion 3),
 * on the one line: band 2 is short of room for a line each. */
function velocityText(state: State, nowMs: number): string {
  const today = nodesFinishedWithinDays(state, nowMs, 1);
  const last7d = nodesFinishedWithinDays(state, nowMs, 7);
  const tasksClosed = tasksClosedWithinDays(state, nowMs, 1);
  const parts = [
    `${plural(today, "node")} done today`,
    `${plural(last7d, "node")} in 7 days`,
    `${plural(tasksClosed, "task")} closed in 24 hours`,
  ];
  return [
    "<p data-velocity>",
    parts.map(escapeHtml).join(" · "),
    " · A node with no recorded <code>done</code> date is not counted.",
    "</p>",
  ].join("");
}

/** Middle, the chart: nodes done per day over the last 14 days
 * (criterion 3), one bar per day, oldest first, its height
 * proportional to the day's count; the accessible name gives the
 * counts in words. */
function velocityChart(state: State, nowMs: number): string {
  const counts = nodesDonePerDay(state, nowMs, CHART_DAYS);
  const max = Math.max(1, ...counts);
  const bars = counts
    .map((c) => `<span style="height:${Math.round((c / max) * 100)}%"></span>`)
    .join("");
  const accessibleName = `nodes done per day, the last ${CHART_DAYS} days: ${counts.join(", ")}`;
  return `<div class="velocity-chart" data-velocity-chart role="img" aria-label="${escapeHtml(accessibleName)}">${bars}</div>`;
}

/** Band 2's left and middle; the caller (`../view/treePage.ts`) places
 * the highlights panel (P5-N052) to the right. */
export function renderProgressStrip(
  state: State,
  classes: Map<string, NodeClass>,
  nowMs: number,
): string {
  return [
    progressTotal(state, classes),
    [
      '<div class="progress-middle">',
      velocityText(state, nowMs),
      velocityChart(state, nowMs),
      "</div>",
    ].join(""),
  ].join("");
}
