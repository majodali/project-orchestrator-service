/**
 * The measures page, `GET /view/<owner>/<repo>/measures` (P5-N101,
 * child 4, criterion 10): the project's seven value measures, each
 * shown as a trend across its five windows, oldest first.
 */

import type { ProjectMeasuresWindowResult } from "../model/projectMeasures.js";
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

export function measuresPagePath(owner: string, repo: string): string {
  return `${projectPath(owner, repo)}/measures`;
}

const ROWS: ReadonlyArray<{
  key: keyof ProjectMeasuresWindowResult["measures"];
  label: string;
}> = [
  { key: "decisionWait", label: "Decision wait" },
  { key: "offeredStepWait", label: "Offered-step wait" },
  { key: "bareFires", label: "Bare fires" },
  { key: "reworkAndRefusals", label: "Rework and refusals" },
  { key: "costPerNodeDone", label: "Cost per node done" },
  { key: "handActions", label: "Hand actions" },
  { key: "leadTime", label: "Lead time" },
];

function cell(value: number | null, reason: string | undefined): string {
  if (value === null) {
    return `<span class="note" title="${escapeHtml(reason ?? "")}">—</span>`;
  }
  const rounded = Number.isInteger(value) ? String(value) : value.toFixed(1);
  return `<span data-measure-value>${escapeHtml(rounded)}</span>`;
}

export function renderMeasuresPage(
  windows: readonly ProjectMeasuresWindowResult[],
  commit: PageCommit,
  projects: readonly Project[],
): string {
  const title = `Measures: ${commit.owner}/${commit.repo}`;
  const selfPath = measuresPagePath(commit.owner, commit.repo);
  // Oldest first, so the trend reads left to right (P5-N101, criterion
  // 10, "the view shows each as a trend"); `windows` itself answers
  // nearest first.
  const oldestFirst = [...windows].reverse();
  const header = oldestFirst
    .map(
      (w) =>
        `<th scope="col" title="${escapeHtml(`${w.from} to ${w.until}`)}">${escapeHtml(w.label)}</th>`,
    )
    .join("");
  const rows = ROWS.map(({ key, label }) => {
    const first = oldestFirst[0]?.measures[key];
    const cells = oldestFirst
      .map(
        (w) =>
          `<td>${cell(w.measures[key].value, w.measures[key].reason)}</td>`,
      )
      .join("");
    return [
      `<tr data-measure="${escapeHtml(key)}">`,
      `<th scope="row">${escapeHtml(label)}<div class="note">${escapeHtml(first?.unit ?? "")}, ${escapeHtml(first?.direction ?? "")}</div></th>`,
      cells,
      "</tr>",
    ].join("");
  }).join("");
  const sources = ROWS.map(
    ({ key, label }) =>
      `<li><strong>${escapeHtml(label)}</strong>: ${escapeHtml(oldestFirst[oldestFirst.length - 1]?.measures[key].source ?? "")}</li>`,
  ).join("");
  const body = [
    pageHeader(commit, selfPath),
    projectSelect(projects, commit),
    sourceLine(commit, commit.sha),
    "<main>",
    `<h1>${escapeHtml(title)}</h1>`,
    `<p class="note">The project's seven value measures, over its five windows (P5-N101). A dash is a window with no line to read, not a zero.</p>`,
    `<table data-measures><thead><tr><th scope="col"></th>${header}</tr></thead><tbody>${rows}</tbody></table>`,
    `<h2>Sources</h2>`,
    `<ul class="plain">${sources}</ul>`,
    "</main>",
  ];
  return pageShell(title, body.join("\n"));
}
