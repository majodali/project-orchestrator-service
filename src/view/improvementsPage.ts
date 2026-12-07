/**
 * The improvement list page, `GET /view/<owner>/<repo>/improvements`
 * (P5-N111, criterion 5): the project's open entries, newest first,
 * each with its place as a link, its source and text.
 */

import type { ImprovementEntry, State } from "../model/schema.js";
import type { Project } from "../projects.js";
import { pageNoticeSection } from "./actions.js";
import {
  escapeHtml,
  pageHeader,
  pageShell,
  projectSelect,
  sourceLine,
  type PageCommit,
} from "./html.js";
import { nodeHref, projectPath, taskPagePath } from "./parts.js";

export function improvementsPagePath(owner: string, repo: string): string {
  return `${projectPath(owner, repo)}/improvements`;
}

/** The entry's place, as a link where one exists: a node or a task's
 * own page, a decision's own node, the page path itself, or a tool
 * named in code with nothing to link to. */
function placeLink(
  entry: ImprovementEntry,
  state: State,
  owner: string,
  repo: string,
  commit: PageCommit,
): string {
  const { place } = entry;
  if (place.node !== undefined) {
    return `<a href="${escapeHtml(nodeHref(owner, repo, place.node, commit.requestedRef))}">${escapeHtml(place.node)}</a>`;
  }
  if (place.decision !== undefined) {
    const decision = state.decisions.find((d) => d.id === place.decision);
    if (decision?.node) {
      return `<a href="${escapeHtml(nodeHref(owner, repo, decision.node, commit.requestedRef))}">${escapeHtml(place.decision)}</a>`;
    }
    return `<code>${escapeHtml(place.decision)}</code>`;
  }
  if (place.task !== undefined) {
    return `<a href="${escapeHtml(taskPagePath(owner, repo, place.task))}">${escapeHtml(place.task)}</a>`;
  }
  if (place.page !== undefined) {
    return `<a href="${escapeHtml(place.page)}"><code>${escapeHtml(place.page)}</code></a>`;
  }
  return `<code>${escapeHtml(place.tool ?? "")}</code>`;
}

function entryLine(
  entry: ImprovementEntry,
  state: State,
  owner: string,
  repo: string,
  commit: PageCommit,
): string {
  return [
    `<li data-improvement="${escapeHtml(entry.id)}">`,
    `<code>${escapeHtml(entry.id)}</code> `,
    placeLink(entry, state, owner, repo, commit),
    ` — <span class="badge" data-improvement-source="${escapeHtml(entry.source)}">${escapeHtml(entry.source)}</span> `,
    `<span data-improvement-text>${escapeHtml(entry.text)}</span>`,
    ` <span class="note">(${escapeHtml(entry.at)}, ${escapeHtml(entry.by)})</span>`,
    "</li>",
  ].join("");
}

export function renderImprovementsPage(
  state: State,
  commit: PageCommit,
  projects: readonly Project[],
): string {
  const title = `Improvements: ${state.project}`;
  const selfPath = improvementsPagePath(commit.owner, commit.repo);
  // Newest first: entries are appended in the order they were seen.
  const entries = [...(state.improvements ?? [])].reverse();
  const body = [
    pageHeader(commit, selfPath),
    projectSelect(projects, commit),
    sourceLine(commit, commit.sha),
    "<main>",
    `<h1>${escapeHtml(title)}</h1>`,
    `<p class="note">${entries.length} open entr${entries.length === 1 ? "y" : "ies"}.</p>`,
    entries.length === 0
      ? ""
      : `<ul class="plain" data-improvements>${entries
          .map((e) => entryLine(e, state, commit.owner, commit.repo, commit))
          .join("")}</ul>`,
    pageNoticeSection(selfPath),
    "</main>",
  ];
  return pageShell(title, body.join("\n"));
}
