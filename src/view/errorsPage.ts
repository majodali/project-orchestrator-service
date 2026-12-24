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
import type { KilledRequestsResult } from "../model/killedRequests.js";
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

/** The reason the read could not be made, named in the same words the
 * two outcomes carry. A spent budget is no longer one of them (node
 * P2-N315): it renders as an incomplete list instead. */
const KILLED_REQUESTS_REASON_TEXT: Record<"no-permission" | "refused", string> =
  {
    "no-permission": "the execution role does not have permission to read it",
    refused: "the read was refused",
  };

/** The incomplete note's words (node P2-N315, specification §5), from
 * `searched` and `stoppedBecause`. */
function incompleteNote(
  searched: { readonly from: string; readonly to: string },
  stoppedBecause: "out-of-budget" | "limit-reached",
): string {
  if (searched.from === searched.to) {
    return "This list is incomplete: the page had no time left to read any of the last 24 hours.";
  }
  const why =
    stoppedBecause === "out-of-budget"
      ? "the page ran out of its own time budget"
      : "the read reached its cap of 200 events";
  return (
    `This list is incomplete: the last 24 hours were read back to ` +
    `${escapeHtml(searched.from)} only, because ${why}. There may be more before that time.`
  );
}

function killedRequestLine(entry: {
  readonly ts: string;
  readonly requestId: string | null;
  readonly durationMs: number | null;
  readonly memoryUsedMb: number | null;
  readonly logStream: string | null;
}): string {
  return [
    "<li>",
    `<span class="note">${escapeHtml(entry.ts)}</span> `,
    entry.requestId
      ? `<code>${escapeHtml(entry.requestId)}</code>`
      : "<code>(unknown request)</code>",
    " — ",
    entry.durationMs === null
      ? "duration unknown"
      : `${escapeHtml(String(Math.round(entry.durationMs)))} ms`,
    ", ",
    entry.memoryUsedMb === null
      ? "memory used unknown"
      : `${escapeHtml(String(entry.memoryUsedMb))} MB used`,
    entry.logStream
      ? ` <span class="note">(<code>${escapeHtml(entry.logStream)}</code>)</span>`
      : "",
    "</li>",
  ].join("");
}

/** The errors page's second section (specification §6; node P2-N315's
 * three states, specification §5): the function's own log group,
 * filtered for a request killed at its limit, since such a request
 * writes no line of its own. */
function killedRequestsSection(killed: KilledRequestsResult): string {
  const heading = "<h2>Requests killed at their limit (last 24 hours)</h2>";
  if (!killed.ok) {
    return [
      "<h2>Requests killed at their limit</h2>",
      `<p class="note" data-killed-requests-unreadable>This could not be read: ${escapeHtml(
        KILLED_REQUESTS_REASON_TEXT[killed.reason],
      )}.</p>`,
    ].join("\n");
  }
  const list =
    killed.entries.length === 0
      ? ""
      : `<ul class="plain" data-killed-requests>${killed.entries
          .map(killedRequestLine)
          .join("")}</ul>`;
  if (!killed.complete) {
    // KilledRequestsResult's own contract: searched and stoppedBecause
    // are always set together when complete is false (readKilledRequests).
    return [
      heading,
      `<p class="note" data-killed-requests-incomplete>${incompleteNote(
        killed.searched!,
        killed.stoppedBecause!,
      )}</p>`,
      killed.entries.length === 0
        ? ""
        : `<p class="note">${killed.entries.length} killed request${
            killed.entries.length === 1 ? "" : "s"
          } in the part read.</p>`,
      list,
    ].join("\n");
  }
  return [
    heading,
    `<p class="note">${killed.entries.length} killed request${
      killed.entries.length === 1 ? "" : "s"
    }.</p>`,
    list,
  ].join("\n");
}

export function renderErrorsPage(
  state: State | null,
  entries: readonly ServiceErrorLine[],
  journalUnreadable: boolean,
  commit: PageCommit,
  projects: readonly Project[],
  killed: KilledRequestsResult,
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
    killedRequestsSection(killed),
    pageNoticeSection(selfPath),
    "</main>",
  ];
  return pageShell(title, body.join("\n"));
}
