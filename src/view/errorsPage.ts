/**
 * The errors page, `GET /view/<owner>/<repo>/errors` (node P2-N266,
 * specification §5): every `service-error` journal line
 * (`src/model/serviceErrorLedger.ts`), newest first, each with its
 * time, its place as a link where one exists, its class, its message
 * and its request identifier. Modelled on the improvements page
 * (`./improvementsPage.ts`), reading the journal rather than the
 * state file.
 */

import type { State } from "../model/schema.js";
import type { ServiceErrorLine } from "../model/serviceErrorLedger.js";
import { newestFirst } from "../model/serviceErrorLedger.js";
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

export function errorsPagePath(owner: string, repo: string): string {
  return `${projectPath(owner, repo)}/errors`;
}

/** The entry's place, as a link where one exists: the node or task
 * the error named, when one was known, or the tool or route it ran
 * under — a plain code span, since a tool named in code has nothing
 * of its own to link to. */
function placeLink(
  entry: ServiceErrorLine,
  state: State | null,
  owner: string,
  repo: string,
  commit: PageCommit,
): string {
  if (entry.node !== null) {
    return `<a href="${escapeHtml(nodeHref(owner, repo, entry.node, commit.requestedRef))}">${escapeHtml(entry.node)}</a>`;
  }
  if (entry.task !== null) {
    return `<a href="${escapeHtml(taskPagePath(owner, repo, entry.task))}">${escapeHtml(entry.task)}</a>`;
  }
  return `<code>${escapeHtml(entry.place ?? "")}</code>`;
}

function entryLine(
  entry: ServiceErrorLine,
  state: State | null,
  owner: string,
  repo: string,
  commit: PageCommit,
): string {
  return [
    "<li>",
    `<span class="note">${escapeHtml(entry.ts)}</span> `,
    placeLink(entry, state, owner, repo, commit),
    ` — <span class="badge">${escapeHtml(entry.class)}</span> `,
    `<span>${escapeHtml(entry.message)}</span>`,
    entry.requestId
      ? ` <span class="note">(<code>${escapeHtml(entry.requestId)}</code>)</span>`
      : "",
    "</li>",
  ].join("");
}

export function renderErrorsPage(
  state: State | null,
  entries: readonly ServiceErrorLine[],
  journalUnreadable: boolean,
  commit: PageCommit,
  projects: readonly Project[],
): string {
  const title = `Errors: ${state?.project ?? `${commit.owner}/${commit.repo}`}`;
  const selfPath = errorsPagePath(commit.owner, commit.repo);
  const sorted = newestFirst(entries);
  const body = [
    pageHeader(commit, selfPath),
    projectSelect(projects, commit),
    sourceLine(commit, commit.sha),
    "<main>",
    `<h1>${escapeHtml(title)}</h1>`,
    journalUnreadable
      ? '<p class="note" data-journal-unreadable>The journal could not be read; some errors may be missing from this list.</p>'
      : "",
    `<p class="note">${sorted.length} error${sorted.length === 1 ? "" : "s"}.</p>`,
    sorted.length === 0
      ? ""
      : `<ul class="plain" data-errors>${sorted
          .map((e) => entryLine(e, state, commit.owner, commit.repo, commit))
          .join("")}</ul>`,
    pageNoticeSection(selfPath),
    "</main>",
  ];
  return pageShell(title, body.join("\n"));
}
