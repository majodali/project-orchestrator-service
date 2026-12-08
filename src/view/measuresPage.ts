/**
 * The measures page, `GET /view/<owner>/<repo>/measures` (P5-N101,
 * child 4, criterion 10): the project's seven value measures, each
 * shown as a trend across its five windows, oldest first.
 */

import type {
  LeadTimeDetail,
  LevelCellKey,
  LevelTable,
  ProjectMeasuresWindowResult,
} from "../model/projectMeasures.js";
import { COMPLEXITY_LEVELS, VALUE_LEVELS } from "../model/levelScale.js";
import { LEVEL_MAX, LEVEL_MIN, type LevelScaleEntry } from "../model/schema.js";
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

function levelTableRows(
  table: LevelTable,
  levels: readonly LevelScaleEntry[],
): string {
  const rows: string[] = [];
  for (let level = LEVEL_MIN; level <= LEVEL_MAX; level += 1) {
    const meaning = levels.find((l) => l.level === level)?.meaning ?? "";
    const row = table[String(level) as LevelCellKey];
    rows.push(
      `<tr><th scope="row" title="${escapeHtml(meaning)}">Level ${level}</th>` +
        `<td>${cell(row.median, row.reason)}</td><td>${escapeHtml(String(row.count))}</td></tr>`,
    );
  }
  const unrated = table.unrated;
  rows.push(
    `<tr><th scope="row">Unrated</th>` +
      `<td>${cell(unrated.median, unrated.reason)}</td><td>${escapeHtml(String(unrated.count))}</td></tr>`,
  );
  return rows.join("");
}

function leadTimeLevelTable(
  by: "complexity" | "value",
  table: LevelTable,
  levels: readonly LevelScaleEntry[],
): string {
  return (
    `<table data-lead-time-by="${by}"><caption>By ${escapeHtml(by)}</caption>` +
    `<thead><tr><th scope="col"></th><th scope="col">Median days</th><th scope="col">Count</th></tr></thead>` +
    `<tbody>${levelTableRows(table, levels)}</tbody></table>`
  );
}

/** The lead-time panel (criterion 12): the nearest window's two
 * tables, by complexity and by value, each with criterion 11's
 * coverage counts beside it; absent when the window's `leadTime`
 * carries no `byComplexity`/`byValue` (no node reached `done` in it,
 * or none carried `added`). */
function leadTimePanel(nearest: ProjectMeasuresWindowResult): string {
  const detail = nearest.measures.leadTime.detail as
    Partial<LeadTimeDetail> | undefined;
  if (!detail?.byComplexity || !detail.byValue || !detail.coverage) return "";
  const { byComplexity, byValue, coverage } = detail;
  return [
    `<h2>Lead time by complexity and by value</h2>`,
    `<p class="note">Reading ${escapeHtml(nearest.label)} (${escapeHtml(nearest.from)} to ${escapeHtml(nearest.until)}).</p>`,
    `<div data-lead-time-tables>`,
    leadTimeLevelTable("complexity", byComplexity, COMPLEXITY_LEVELS),
    `<p class="note">Coverage: ${coverage.complexity.estimate} estimate, ` +
      `${coverage.complexity.model} model, ${coverage.complexity.none} none.</p>`,
    leadTimeLevelTable("value", byValue, VALUE_LEVELS),
    `<p class="note">Coverage: ${coverage.value.own} own, ` +
      `${coverage.value.inherited} inherited, ${coverage.value.none} none.</p>`,
    `</div>`,
  ].join("\n");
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
    leadTimePanel(windows[0]!),
    `<h2>Sources</h2>`,
    `<ul class="plain">${sources}</ul>`,
    "</main>",
  ];
  return pageShell(title, body.join("\n"));
}
