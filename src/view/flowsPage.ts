/**
 * The flows page, `GET /view/<owner>/<repo>/flows` (P5-N101, child 7,
 * criterion 14): every flow the state holds, its adherence and its
 * median steps and minutes against its bounds, and any run still
 * going, shown against its bounds while it is still going.
 */

import type { FlowFigures } from "../model/flows.js";
import type { Project } from "../projects.js";
import {
  escapeHtml,
  pageHeader,
  pageShell,
  projectSelect,
  sourceLine,
  type PageCommit,
} from "./html.js";
import { projectPath } from "./parts.js";

export function flowsPagePath(owner: string, repo: string): string {
  return `${projectPath(owner, repo)}/flows`;
}

function cell(
  value: number | null,
  reason: string | undefined,
  fractionDigits = 0,
): string {
  if (value === null) {
    return `<span class="note" title="${escapeHtml(reason ?? "")}">—</span>`;
  }
  const rounded =
    fractionDigits === 0
      ? String(Math.round(value))
      : value.toFixed(fractionDigits);
  return `<span data-flow-value>${escapeHtml(rounded)}</span>`;
}

function ongoingList(flow: FlowFigures): string {
  if (flow.ongoing.length === 0) return "";
  const items = flow.ongoing
    .map((r) => {
      const over =
        r.minutesSoFar > flow.bounds.maxMinutes ||
        r.stepsSoFar > flow.bounds.maxSteps
          ? ' data-flow-ongoing-over="true"'
          : "";
      return (
        `<li data-flow-ongoing${over}>` +
        `${escapeHtml(r.node ?? "(no node)")}: ` +
        `${escapeHtml(String(r.stepsSoFar))} of at most ${escapeHtml(String(flow.bounds.maxSteps))} step(s) so far, ` +
        `${escapeHtml(r.minutesSoFar.toFixed(0))} of at most ${escapeHtml(String(flow.bounds.maxMinutes))} minute(s) so far` +
        "</li>"
      );
    })
    .join("");
  return `<ul class="plain" data-flow-ongoing-list>${items}</ul>`;
}

export function renderFlowsPage(
  flows: readonly FlowFigures[],
  commit: PageCommit,
  projects: readonly Project[],
): string {
  const title = `Flows: ${commit.owner}/${commit.repo}`;
  const selfPath = flowsPagePath(commit.owner, commit.repo);
  const rows =
    flows.length === 0
      ? `<tr><td colspan="5" class="note">No flow is set yet (flow_set).</td></tr>`
      : flows
          .map(
            (f) =>
              `<tr data-flow="${escapeHtml(f.flowId)}">` +
              `<th scope="row">${escapeHtml(f.name)}<div class="note">${escapeHtml(f.flowId)}</div></th>` +
              `<td>${cell(f.adherence.value, f.adherence.reason, 2)}</td>` +
              `<td>${cell(f.steps.value, f.steps.reason)}</td>` +
              `<td>${cell(f.minutes.value, f.minutes.reason)}</td>` +
              `<td>${ongoingList(f) || `<span class="note">none</span>`}</td>` +
              "</tr>",
          )
          .join("");
  const limits = flows
    .map(
      (f) =>
        `<li><strong>${escapeHtml(f.name)}</strong>: ${escapeHtml(f.limit)}.</li>`,
    )
    .join("");
  const body = [
    pageHeader(commit, selfPath),
    projectSelect(projects, commit),
    sourceLine(commit, commit.sha),
    "<main>",
    `<h1>${escapeHtml(title)}</h1>`,
    `<p class="note">Each flow's ideal process, and how the real one departs from it (P5-N101). A dash is a flow with no closed run to read, not a zero.</p>`,
    "<table data-flows><thead><tr>" +
      '<th scope="col"></th><th scope="col">Adherence</th><th scope="col">Median steps</th>' +
      '<th scope="col">Median minutes</th><th scope="col">Still going</th>' +
      "</tr></thead><tbody>" +
      rows +
      "</tbody></table>",
    limits.length > 0
      ? `<h2>What each flow's limit is</h2><ul class="plain">${limits}</ul>`
      : "",
    "</main>",
  ];
  return pageShell(title, body.join("\n"));
}
