/**
 * The view's index, `GET /view` (P2-N057, criterion 1): one row per
 * project this deployment serves, each with how many of its nodes
 * offer a step, are in flight, or wait on the owner, and a link to its
 * tree. Read apart from treePage.ts: this page shows no one project's
 * plan, only the roll-up every project's own tree already classifies
 * nodes into (../model/check.ts, `classifyAll`).
 */

import { classifyAll } from "../model/check.js";
import type { State } from "../model/schema.js";
import type { Project } from "../projects.js";
import { escapeHtml, pageShell } from "./html.js";
import { projectPath } from "./parts.js";

/** One project's row: its state at the commit read, or why it could
 * not be read. */
export interface ProjectRow {
  project: Project;
  state: State | null;
  sha: string | null;
  /** Set when the project's state file could not be read at all (a
   * GitHub or App failure); distinct from a state that was read but
   * does not validate (`state === null` with `sha` set). */
  error: string | null;
}

interface Counts {
  offered: number;
  inFlight: number;
  waitingOnOwner: number;
}

/** A project's counts (criterion 1): offered is a node ready to start
 * on its own (`classifyAll`'s "actionable"), in flight is one with an
 * open task, waiting on the owner is one held for them — each over
 * the work nodes only, as the tree page's own summary counts them
 * (../view/treePage.ts, `summary`: "Counts are over the work nodes:
 * check nodes count in no total"). */
function countsOf(state: State): Counts {
  const classes = classifyAll(state);
  const work = state.nodes.filter((n) => n.kind !== "check");
  const count = (cls: string): number =>
    work.filter((n) => classes.get(n.id) === cls).length;
  return {
    offered: count("actionable"),
    inFlight: count("in-flight"),
    waitingOnOwner: count("gated"),
  };
}

function countsLine(c: Counts): string {
  return [
    `<span data-count-offered="${c.offered}">${c.offered} offered</span>`,
    `<span data-count-flight="${c.inFlight}">${c.inFlight} in flight</span>`,
    `<span data-count-owner="${c.waitingOnOwner}">${c.waitingOnOwner} waiting on the owner</span>`,
  ].join(" · ");
}

function projectRow(row: ProjectRow): string {
  const id = `${row.project.owner}/${row.project.repo}`;
  const href = projectPath(row.project.owner, row.project.repo);
  const link = `<a class="row-title" href="${escapeHtml(href)}">${escapeHtml(id)}</a>`;
  if (row.error !== null) {
    return `<li data-project="${escapeHtml(id)}">${link} <span class="error" data-error>${escapeHtml(row.error)}</span></li>`;
  }
  if (row.state === null) {
    return `<li data-project="${escapeHtml(id)}">${link} <span class="error" data-error>its state file does not validate; see its tree for the problems</span></li>`;
  }
  return `<li data-project="${escapeHtml(id)}">${link} <span class="counts">${countsLine(countsOf(row.state))}</span></li>`;
}

export function renderIndexPage(rows: readonly ProjectRow[]): string {
  const body = [
    "<main>",
    "<h1>Projects</h1>",
    rows.length === 0
      ? '<p class="note" data-empty>This deployment serves no project.</p>'
      : `<ul class="plain" data-projects>${rows.map(projectRow).join("")}</ul>`,
    "</main>",
  ].join("\n");
  return pageShell("Projects", body);
}
