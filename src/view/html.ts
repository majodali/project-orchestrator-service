/**
 * What every web-view page carries: the header naming the ref, the
 * full SHA and the fetch time; the source line naming the state file
 * the page renders; document links pinned to the SHA; and no script.
 * Since the rebuild's milestone 2 the pages target a desktop browser
 * and read `orchestration/state.json`. Every value read from a file
 * passes `escapeHtml` before it reaches the page.
 */

import { createHash } from "node:crypto";

import type { Project } from "../projects.js";

/** The repository a page reads, for links to GitHub. */
export interface RepoCoordinates {
  owner: string;
  repo: string;
}

/** The commit a page was read at (decision 5). */
export interface PageCommit extends RepoCoordinates {
  /** The `ref` query parameter as received, or undefined when none was. */
  requestedRef: string | undefined;
  /** The ref resolved: the requested ref, or the default branch's name. */
  resolvedRef: string;
  sha: string;
  /** ISO-8601 time the page's reads completed. */
  fetchedAt: string;
  /** The commit's check status: a summary, or null when it could not
   * be read; absent on a page that did not ask. */
  checks?: { state: string; failing: string[] } | null;
  /** The version marker's presigned GET URL (node P2-N025, C3): set
   * only on a live page (`requestedRef === undefined`) whose
   * deployment has a marker configured (src/marker/default.ts).
   * Absent otherwise, which `pageHeader` below reads as "no marker
   * URL to poll" — the live script then polls
   * `data-version-path` as it did before this node. */
  markerUrl?: string;
  /** The path the live page posts its visible seconds to (P6-N011,
   * "The time the view was in focus"), set only on a live page whose
   * project has `measure.focus.enabled` true. Absent otherwise, which
   * `pageHeader` below reads as "no path to post to" — the script
   * posts nothing. */
  focusPostPath?: string;
  /** The bucket, in minutes, the live page posts at — set together
   * with `focusPostPath`. */
  focusBucketMinutes?: number;
  /** GitHub's hourly allowance as last seen on any call this container
   * made (node P2-N289, criterion 14): `null` before any call has
   * answered with the headers, same as `describeLastSeenGithubRateLimit`
   * itself (src/planRegister/defaultFetcher.ts); absent on a page that
   * did not ask, same as `checks` above. */
  githubRateLimit?: {
    remaining: number;
    limit: number;
    resetAt: string;
  } | null;
  /** Set only when this page was answered from the kept reading
   * rather than a live GitHub call (node P2-N294, criteria 4 and 5):
   * the ISO-8601 time that reading was taken. Absent on a live read
   * and on a page at an explicit `ref`, which `pageHeader` below
   * reads as "show no reading-age line". */
  readingTakenAt?: string;
}

/** What the header of an error page knows: the SHA is absent when the
 * ref itself did not resolve. */
export interface ErrorPageCommit extends RepoCoordinates {
  requestedRef: string | undefined;
  resolvedRef: string | undefined;
  sha: string | undefined;
  fetchedAt: string;
  /** Same as `PageCommit.githubRateLimit` above — most useful here,
   * since a read refused for the exhausted limit is exactly the error
   * page that shows it. */
  githubRateLimit?: {
    remaining: number;
    limit: number;
    resetAt: string;
  } | null;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** How long ago `sinceIso` was, as of `nowIso`, in the coarsest unit
 * that reads as at least one: minutes under an hour, hours under a
 * day, days otherwise (nodePanel.ts's own criterion 3, shared with
 * nodePage.ts's deadline row, P2-N272, and `pageHeader`'s own
 * reading-age line, P2-N294). */
export function elapsedSince(sinceIso: string, nowIso: string): string {
  const ms = Math.max(0, Date.parse(nowIso) - Date.parse(sinceIso));
  const [n, unit] =
    ms < HOUR_MS
      ? [Math.max(1, Math.round(ms / MINUTE_MS)), "minute"]
      : ms < DAY_MS
        ? [Math.max(1, Math.round(ms / HOUR_MS)), "hour"]
        : [Math.max(1, Math.round(ms / DAY_MS)), "day"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * An author's free text (a node's note, a decision's question, a
 * hold's reason, a task's summary, and the like): every character
 * escaped, and a backtick-delimited run shown in the page's code
 * style. Nothing else is interpreted. The caller wraps the result in
 * an element carrying the `pre` class (`white-space:pre-wrap`, below)
 * where the text's line breaks and blank lines matter.
 */
export function richText(value: string): string {
  return value
    .split(/(`[^`]+`)/g)
    .map((part) =>
      part.startsWith("`") && part.endsWith("`")
        ? `<code>${escapeHtml(part.slice(1, -1))}</code>`
        : escapeHtml(part),
    )
    .join("");
}

/**
 * The one style sheet. No declaration forces a page wider than a
 * 360-pixel phone screen (V12): a pixel minimum is always capped at
 * the viewport, by `min(…,100%)` or by shrinking as a flex item.
 * Long SHAs, refs and notes wrap instead of scrolling.
 */
export const PAGE_CSS = [
  ":root{--fg:#1f2328;--muted:#59636e;--bg:#f6f8fa;--card:#fff;--line:#d1d9e0;--soft:#eef1f4;--link:#0969da;--done:#1a7f37;--owner:#bc4c00;--progress:#0969da;--pending:#8250df;--ready:#59636e;--err:#b42318;--dep-requires:#0e7490;--dep-required-by:#be185d}",
  "*{box-sizing:border-box}",
  "body{margin:0;padding:16px 24px 40px;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:15px;line-height:1.5;color:var(--fg);background:var(--bg);overflow-wrap:anywhere}",
  // The sign-in page is the one page that keeps a narrow column
  // (P5-N030, criterion 1): every other page's header, main and
  // source line fill body's content box, which is the window less
  // the 24px padding stated above on each side.
  "main.narrow{max-width:420px;margin-left:auto;margin-right:auto}",
  "a{color:var(--link);text-decoration:none}",
  "a:hover{text-decoration:underline}",
  "header{font-size:13px;color:var(--muted);background:var(--card);border:1px solid var(--line);border-radius:8px;padding:8px 12px;margin-bottom:8px;display:flex;flex-wrap:wrap;gap:2px 24px}",
  "header p{margin:0}",
  ".source{font-size:13px;color:var(--muted);margin-bottom:14px;padding:6px 12px;border-left:3px solid var(--line)}",
  "code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px}",
  "h1{font-size:24px;line-height:1.3;margin:8px 0 10px}",
  "h1 .id{font-size:14px;font-weight:400;margin-left:8px}",
  "h2{font-size:14px;margin:0 0 8px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted)}",
  "section{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px 14px;margin:0 0 12px}",
  ".columns{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:12px;margin:0 0 12px}",
  ".columns>section{margin:0}",
  ".note{font-size:14px;color:var(--muted)}",
  "p.note{margin:4px 0}",
  "p.outcome{margin:4px 0 8px}",
  ".error{color:var(--err)}",
  ".crumbs{font-size:13px;color:var(--muted);margin:0 0 4px}",
  "dl{display:grid;grid-template-columns:minmax(0,max-content) minmax(0,1fr);margin:0 0 8px;border:1px solid var(--line);border-radius:6px;overflow:hidden;font-size:14px}",
  "dt,dd{margin:0;padding:5px 10px;border-top:1px solid var(--line)}",
  "dt:first-of-type,dt:first-of-type+dd{border-top:0}",
  "dt{color:var(--muted);background:var(--soft);font-weight:500;max-width:180px}",
  "section ul{padding-left:20px;margin:4px 0}",
  "ul.plain{list-style:none;padding:0}",
  "ul.plain>li{padding:6px 0;border-top:1px solid var(--line)}",
  "ul.plain>li:first-child{border-top:0;padding-top:0}",
  ".id{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:var(--muted)}",
  ".stage{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}",
  ".badge{display:inline-block;font-size:12px;line-height:1.4;padding:0 8px;border-radius:10px;border:1px solid currentColor;white-space:nowrap;vertical-align:middle}",
  ".c-done{color:var(--done)}.c-gated{color:var(--owner)}.c-blocked{color:var(--err)}.c-in-flight,.c-in-progress{color:var(--progress)}.c-waiting{color:var(--pending)}.c-actionable{color:var(--ready)}.c-parked,.c-paused{color:var(--muted)}",
  // The page's one status vocabulary (node P5-N064, C2; the
  // specification's "Nine classes, six marks"): six colours, each
  // distinct from the other five, shared by the gutter mark here and,
  // later, band 1's chips and every children's bar.
  ".mark{display:inline-block;flex:none;width:16px;text-align:center;font-size:13px;line-height:1.3}",
  ".m-needs-you{color:var(--owner)}.m-blocked{color:var(--err)}.m-running{color:var(--progress)}.m-ready{color:var(--pending)}.m-waiting{color:var(--muted)}.m-done{color:var(--done)}",
  // The children's bar (node P5-N065, C3): an SVG, not a `<div>` sized
  // by inline `style="width:…"` (the policy below blocks every
  // inline style attribute; ./parts.ts's `childrenBar` says why). Each
  // `<rect>` is one segment, in the same fixed order, the gutter
  // mark's own colour (`.m-<slug>` above sets `color`; `fill` just
  // reads it back), so the six-colour vocabulary never forks.
  ".bar{display:block;flex:1 1 60px;min-width:40px;max-width:160px;height:6px;border-radius:3px;overflow:hidden;background:var(--soft)}",
  ".bar rect{fill:currentColor}",
  "ul.tree{list-style:none;margin:0;padding:0;background:var(--card);border:1px solid var(--line);border-radius:8px;overflow:hidden}",
  "ul.tree ul{list-style:none;margin:0 0 0 10px;padding:0 0 0 10px;border-left:1px solid var(--line)}",
  "ul.tree li{margin:0}",
  "ul.tree>li+li{border-top:1px solid var(--line)}",
  // One line per row (node P5-N063, C1, criteria 1-3): tight padding
  // and line-height instead of the old two-line row.
  "summary,.leaf{display:flex;flex-wrap:nowrap;align-items:center;gap:6px;padding:3px 10px;line-height:1.3;cursor:pointer;list-style:none;overflow:hidden}",
  ".leaf{cursor:auto;padding-left:34px}",
  "summary::-webkit-details-marker{display:none}",
  "summary::before{content:'\\25B8';flex:none;width:16px;font-size:16px;line-height:20px;color:var(--muted);transition:transform .1s}",
  "details[open]>summary::before{transform:rotate(90deg)}",
  "summary:hover,.leaf:hover{background:var(--soft)}",
  ".row-title{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
  ".counts{margin:0;font-size:14px}",
  ".flag{display:inline-block;font-size:12px;padding:0 7px;border-radius:10px;color:#fff}",
  ".f-changed{background:var(--pending)}",
  // The decision count badge (criterion 4: at most two text elements
  // besides the title — the identifier, and this count).
  ".dcount{display:inline-block;flex:none;font-size:12px;line-height:1.4;padding:0 6px;border-radius:9px;background:var(--owner);color:#fff}",
  // D222's quasi-status, kept as a visual edge, not a text flag
  // (D438's "Nine classes six marks"): a green edge for a node that
  // simply advanced, the stronger owner colour for one whose own task
  // closed `needs-judgment` or `blocked`.
  "li[data-node][data-quasi]>summary,li[data-node][data-quasi]>.leaf{box-shadow:inset 3px 0 0 var(--done)}",
  "li[data-node][data-quasi-strong]>summary,li[data-node][data-quasi-strong]>.leaf{box-shadow:inset 3px 0 0 var(--owner)}",
  // The search box above the tree (node P5-N067, C5): sits beside the
  // "Next needing you" control in the same row, so `[data-search]`
  // overrides that control's own top-level margin rather than
  // stacking two.
  "[data-search]{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0 0 10px}",
  "[data-search] [data-attention-control]{margin:0}",
  "[data-search-input]{flex:1 1 180px;min-width:120px;font-size:14px;padding:6px 10px}",
  // "Collapse all" and the shown-of-total count (node P5-N075, D476),
  // the same row.
  "[data-collapse-all]{font-size:14px;padding:6px 12px}",
  "[data-shown-count]{margin:0;font-size:13px;color:var(--muted)}",
  "li[data-node][data-search-hidden]{display:none}",
  "li[data-node][data-search-dim]>summary,li[data-node][data-search-dim]>.leaf{opacity:.5}",
  // A plan line's name and purpose, above that line's roots (node
  // P5-N099): server-rendered chrome, not a node — no fold, no
  // selection, no "n of m shown" count, only the same hidden flag a
  // row carries, which the search applies by the same rule.
  "li[data-line]{padding:6px 10px}",
  "li[data-line] .line-name{font-weight:600}",
  "li[data-line] .line-purpose{display:block;color:var(--muted);font-size:13px;margin-top:2px}",
  "li[data-line][data-search-hidden]{display:none}",
  "mark{background:color-mix(in srgb,var(--owner) 40%,transparent);color:inherit;border-radius:2px}",
  "[data-attention-control]{margin:0 0 10px}",
  "[data-next-attention]{font-size:14px;padding:6px 12px}",
  "[data-next-attention][disabled]{opacity:.5;cursor:default}",
  "summary.attention,.leaf.attention{background:color-mix(in srgb,var(--owner) 9%,var(--card));box-shadow:inset 3px 0 0 var(--owner)}",
  "ul.decisions{flex-basis:100%;list-style:none;margin:2px 0 4px;padding:0 0 0 26px;font-size:14px}",
  ".leaf ul.decisions{padding-left:0}",
  "ul.decisions li{padding:2px 0}",
  "section.problems{border-color:var(--err)}",
  "section.problems h2{color:var(--err)}",
  "section.merge-watch-failed{border-color:var(--err)}",
  "section.merge-watch-failed h2{color:var(--err)}",
  "section.deployment-wait{border-color:var(--owner)}",
  "section.deployment-wait h2{color:var(--owner)}",
  // Long prose (a node's note, a decision's text, a task's summary)
  // keeps a readable line length at the full window width (P5-N030,
  // criterion 3): 70ch, inside the usual 50-75-character range for a
  // line of text. `.pre` bounds the note and the summary directly, a
  // block or table cell in every place either appears; a decision's
  // text sits in an inline span next to its badge, so the bound goes
  // on the list item that holds the whole line instead.
  ".pre{white-space:pre-wrap;max-width:70ch}",
  "ul.plain>li,ul.decisions>li{max-width:70ch}",
  ".table-wrap{max-width:100%;overflow-x:auto}",
  "table{border-collapse:collapse;width:100%;font-size:13px}",
  "th,td{border:1px solid var(--line);padding:4px 8px;text-align:left;vertical-align:top}",
  "th{background:var(--soft);color:var(--muted);font-weight:600}",
  "table.tasks th,table.tasks td{white-space:nowrap;overflow-wrap:normal}",
  "table.tasks td:nth-child(6),table.tasks td:nth-child(7),table.tasks th:nth-child(7){overflow-wrap:anywhere}",
  "table.tasks td:nth-child(6){white-space:normal}",
  "table.tasks td:nth-child(7){white-space:pre-wrap}",
  // The criteria table (node P5-N091, "The table"; node P5-N127,
  // child B, criterion 6): the number column never wraps; the
  // Criterion and Status columns both do, with `overflow-wrap:anywhere`
  // so a criterion with no space in it — the longest today is 560
  // characters, on P2-N218 — or a long status cell still cannot push
  // the page sideways.
  "table.criteria td:first-child{white-space:nowrap}",
  "table.criteria td:not(:first-child){overflow-wrap:anywhere}",
  "form p{margin:0 0 10px}",
  "form.decide{margin:8px 0 2px;padding:8px 10px;border:1px solid var(--line);border-radius:6px;background:var(--soft);font-size:14px}",
  "form.decide p{margin:6px 0 0}",
  ".choices{display:flex;flex-direction:column;gap:4px}",
  ".choice{display:flex;align-items:center;gap:6px;flex-wrap:wrap}",
  ".choice input[type=radio],.choice input[type=checkbox]{margin:0;padding:0}",
  "form.decide input[type=text],form.act input[type=text]{font-size:14px;padding:5px 8px}",
  "form.decide button,form.act button,form.discuss button,form.operate button{font-size:14px;padding:5px 12px}",
  "form.act{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0 0 8px}",
  "form.act [data-action-sentence]{flex-basis:100%}",
  "form.act [data-action-status],form.discuss [data-action-status],form.operate [data-action-status]{flex-basis:100%;margin:4px 0 0}",
  "[data-action-status]{font-weight:600}",
  "form.discuss,form.operate{display:inline-block;margin:0 0 4px}",
  "[data-decision-context-body]{margin:6px 0 0}",
  ".checks-failing{color:var(--err);font-weight:600}.checks-passing{color:var(--done)}",
  ".kind{display:inline-block;font-size:11px;line-height:1.4;padding:0 6px;border-radius:4px;background:var(--soft);color:var(--muted);text-transform:uppercase;letter-spacing:.04em;vertical-align:middle}",
  ".committed{margin:0 0 10px;padding:6px 12px;border-left:3px solid var(--done);background:var(--card);font-size:14px}",
  "section.highlights{border-left:3px solid var(--link)}",
  "section.highlights[data-stale]{border-left-color:var(--owner)}",
  "section.highlights p{margin:0 0 6px}",
  "section.highlights p:last-child{margin-bottom:0}",
  "input,select,button{font:inherit;font-size:16px;max-width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--fg)}",
  // The project select (node P5-N048, criteria 1-2): the same place on
  // every project-scoped page, whether the deployment serves one
  // project or several, so adding a second project moves nothing.
  "[data-project-select]{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:0 0 8px;font-size:14px}",
  "[data-project-select] select{font-size:14px;padding:4px 8px}",
  "[data-project-select] button{font-size:14px;padding:4px 10px}",
  "button{background:var(--link);border-color:var(--link);color:#fff;cursor:pointer}",
  // The tree and the panel divide the width 3:2 past their stated
  // minimum (P5-N030, criterion 2): `min(…,100%)` keeps that minimum
  // from forcing sideways scroll once the window is narrower than it
  // (criterion 4), where `flex-wrap` already stacks the two instead.
  ".split{display:flex;flex-wrap:wrap;align-items:flex-start;gap:12px}",
  ".split>section{flex:3 1 420px;min-width:min(420px,100%)}",
  "aside[data-node-panel]{flex:2 1 320px;min-width:min(320px,100%);background:var(--card);border:1px solid var(--line);border-radius:8px;position:sticky;top:12px;max-height:calc(100vh - 24px);overflow:auto}",
  "aside[data-node-panel][hidden]{display:none}",
  ".panel{padding:12px 14px}",
  ".panel-head h1{font-size:18px;margin:0 0 4px}",
  "li[data-node].selected>summary,li[data-node].selected>.leaf{box-shadow:inset 3px 0 0 var(--link)}",
  // The selected node's dependencies (P5-N023, X6): what it requires
  // and what requires it, each direct or transitive, the transitive
  // ones in a lighter tint of the same colour.
  "li[data-node].dep-requires>summary,li[data-node].dep-requires>.leaf{box-shadow:inset 3px 0 0 var(--dep-requires);background:color-mix(in srgb,var(--dep-requires) 12%,var(--card))}",
  "li[data-node].dep-requires-indirect>summary,li[data-node].dep-requires-indirect>.leaf{box-shadow:inset 3px 0 0 color-mix(in srgb,var(--dep-requires) 45%,var(--card));background:color-mix(in srgb,var(--dep-requires) 5%,var(--card))}",
  "li[data-node].dep-required-by>summary,li[data-node].dep-required-by>.leaf{box-shadow:inset 3px 0 0 var(--dep-required-by);background:color-mix(in srgb,var(--dep-required-by) 12%,var(--card))}",
  "li[data-node].dep-required-by-indirect>summary,li[data-node].dep-required-by-indirect>.leaf{box-shadow:inset 3px 0 0 color-mix(in srgb,var(--dep-required-by) 45%,var(--card));background:color-mix(in srgb,var(--dep-required-by) 5%,var(--card))}",
  "button.linklike{background:none;border:none;color:var(--link);padding:0;font:inherit;font-size:inherit;cursor:pointer;text-decoration:none}",
  "button.linklike:hover{text-decoration:underline}",
  // Screen-reader-only: the page's one heading, kept for a document
  // outline with no visible text (node P5-N063, C1: band 1 replaces
  // the visible title).
  ".visually-hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}",
  // The landing page's three bands (node P5-N063, C1, criterion 1):
  // the page itself never scrolls; band 3 (`main.band3`) fills what
  // bands 1 and 2 leave, and its own tree and panel scroll on their
  // own instead.
  "body.landing{margin:0;padding:0;height:100vh;overflow:hidden;display:flex;flex-direction:column}",
  ".band1{flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;padding:4px 16px;border-bottom:1px solid var(--line);background:var(--card);max-height:40px;overflow:hidden}",
  ".band1 [data-project-select]{margin:0}",
  // Band 2 (node P5-N066, C4, contract table "the left and middle are
  // the progress and velocity strip; the right is the highlights
  // panel"): three columns side by side, so the row's own height is
  // the tallest column's, not their sum.
  ".band2{flex:none;display:flex;flex-wrap:wrap;align-items:flex-start;gap:2px 24px;padding:3px 16px;border-bottom:1px solid var(--line);background:var(--card);font-size:12px;line-height:1.2}",
  // Left and middle size to their own content rather than share band
  // 2's width in equal thirds; the highlights panel (P5-N052), often
  // the only one of the three with real width to spare, absorbs
  // whatever is left over. Within each, the total and the per-line
  // figures sit on the one line where there is room (not stacked),
  // and so do the velocity text and its chart — but still wrap, each
  // down to nothing below `min-width:0`, rather than hold the page
  // open past a narrow viewport's own width (V12's phone check).
  ".progress-left,.progress-middle{flex:0 1 auto;min-width:0;max-width:100%;display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 10px}",
  ".progress-left>*,.progress-middle>*{min-width:0}",
  ".progress-right{flex:1 1 200px;min-width:0}",
  ".progress-left p,.progress-middle p{margin:0}",
  ".lines{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:2px 10px}",
  ".lines>li{padding:0}",
  ".velocity-chart{display:flex;align-items:flex-end;gap:2px;height:14px}",
  ".velocity-chart span{display:block;flex:1;min-width:3px;background:var(--link);border-radius:1px 1px 0 0}",
  ".progress-right .highlights{margin:0}",
  ".chips{display:flex;flex-wrap:nowrap;gap:6px}",
  ".chip{font-size:12px;padding:2px 9px;border-radius:12px}",
  // The chip's own dropdown (node P5-N090): `.chip-wrap`'s own
  // `position:relative` sits the list directly under its own chip,
  // which would otherwise be clipped by band1's `overflow:hidden`
  // (unlike `.provenance-body` below, whose containing block escapes
  // band1 entirely) — so `.band1:has(...)` further down lifts that
  // clipping only while a list is actually open, past band1's 40px cap.
  ".chip-wrap{position:relative}",
  ".chip-list{position:absolute;top:100%;left:0;z-index:2;margin:4px 0 0;padding:4px 0;list-style:none;background:var(--card);border:1px solid var(--line);border-radius:8px;max-height:min(320px,70vh);overflow:auto;min-width:200px;max-width:min(320px,calc(100vw - 24px))}",
  // A chip past the middle of a narrow viewport opens a list that
  // would run past the right edge anchored at `left:0`; appScript.ts
  // measures that at open and adds this class instead of a style
  // attribute, which the CSP above would block (criterion 4, phone
  // width).
  ".chip-list.chip-list--flip{left:auto;right:0}",
  ".chip-list[hidden]{display:none}",
  ".chip-list li{padding:0}",
  ".chip-list button.linklike{display:block;width:100%;text-align:left;padding:6px 10px;white-space:normal}",
  ".band1:has(.chip-list:not([hidden])){overflow:visible}",
  ".provenance{font-size:12px;color:var(--muted);margin-left:auto}",
  ".provenance summary{cursor:pointer;list-style:none}",
  ".provenance summary::-webkit-details-marker{display:none}",
  ".provenance-body{position:absolute;top:44px;right:16px;z-index:1;padding:8px 12px;background:var(--card);border:1px solid var(--line);border-radius:8px;font-size:13px;max-width:min(480px,calc(100vw - 32px))}",
  "main.band3{flex:1;min-height:0;display:flex;flex-direction:column;padding:10px 16px;overflow:hidden}",
  "main.band3 .split{flex:1;min-height:0}",
  "body.landing .split>section{height:100%;overflow:auto}",
  "body.landing aside[data-node-panel]{position:static;top:auto;max-height:none;height:100%;overflow:auto}",
  "@media (prefers-color-scheme:dark){:root{--fg:#e6edf3;--muted:#9198a1;--bg:#0d1117;--card:#151b23;--line:#3d444d;--soft:#212830;--link:#4493f8;--done:#3fb950;--owner:#f0883e;--progress:#4493f8;--pending:#ab7df8;--ready:#9198a1;--err:#ff7b72;--dep-requires:#22d3ee;--dep-required-by:#f472b6}}",
].join("\n");

const CSS_HASH = createHash("sha256").update(PAGE_CSS).digest("base64");

/**
 * Every `/view` response carries these (V11). The policy allows no
 * script and no framing, and lets the one style element run by its
 * hash, not by `unsafe-inline`.
 *
 * `extraConnectSrc` (node P2-N025, C3) widens `connect-src` beyond
 * `'self'`: the live script's own fetch of the version marker's
 * presigned URL is same-origin to nothing (it names the S3 bucket's
 * own host), so a deployment with the marker configured names that
 * one origin here (src/view/routes.ts, from
 * src/marker/default.ts's `defaultMarkerOrigin`); an unconfigured
 * deployment passes none, and the policy is exactly what it was
 * before this node.
 */
export function viewSecurityHeaders(
  extraConnectSrc: readonly string[] = [],
): Readonly<Record<string, string>> {
  return {
    "Content-Security-Policy": [
      "default-src 'none'",
      "script-src 'self'",
      `style-src 'sha256-${CSS_HASH}'`,
      "img-src 'none'",
      `connect-src ${["'self'", ...extraConnectSrc].join(" ")}`,
      "form-action 'self'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
    ].join("; "),
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
  };
}

/** The policy with no marker origin added — every caller before this
 * node, and any test that does not itself configure a marker. */
export const VIEW_SECURITY_HEADERS = viewSecurityHeaders();

/** A link to a file in GitHub's file view, at a full SHA (decision 6). */
export function blobUrl(
  repo: RepoCoordinates,
  sha: string,
  path: string,
): string {
  const encodedPath = path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `https://github.com/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/blob/${sha}/${encodedPath}`;
}

export function commitUrl(repo: RepoCoordinates, sha: string): string {
  return `https://github.com/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/commit/${sha}`;
}

/** A link between pages, carrying the received `ref` unchanged, or no
 * `ref` when the page received none (decision 5). */
export function viewLink(
  path: string,
  requestedRef: string | undefined,
): string {
  return requestedRef === undefined
    ? path
    : `${path}?ref=${encodeURIComponent(requestedRef)}`;
}

/** The file every page renders. */
export const STATE_PATH = "orchestration/state.json";

/**
 * The source line: the state file the page renders, linked at the
 * page's SHA, and its authority. During the rebuild the state file is
 * the progress truth, under the deviation from K-003 (the Backlog is
 * the single source of progress truth) recorded in the coordinating
 * repository's Classification. A page with no resolved SHA names the
 * file without a link.
 */
export function sourceLine(
  repo: RepoCoordinates | undefined,
  sha: string | undefined,
  newTab = false,
): string {
  const authority =
    "the progress truth during the rebuild, under the deviation from K-003 recorded in docs/classification.md";
  if (repo && sha) {
    const attrs = newTab ? ' target="_blank" rel="noopener"' : "";
    return `<p class="source" data-source>Rendered from <a href="${escapeHtml(blobUrl(repo, sha, STATE_PATH))}"${attrs}><code>${escapeHtml(STATE_PATH)}</code> at ${escapeHtml(sha.slice(0, 7))}</a>, ${authority}.</p>`;
  }
  return `<p class="source" data-source>Renders <code>${escapeHtml(STATE_PATH)}</code>, ${authority}. No commit resolved for this page.</p>`;
}

function refLine(
  requestedRef: string | undefined,
  resolvedRef: string | undefined,
): string {
  if (requestedRef !== undefined) {
    return `<p>Ref requested: <code data-ref>${escapeHtml(requestedRef)}</code></p>`;
  }
  const branch =
    resolvedRef === undefined
      ? "the default branch"
      : `the default branch, <code>${escapeHtml(resolvedRef)}</code>`;
  return `<p>Ref requested: none, so <span data-ref>${branch}</span></p>`;
}

/**
 * The header (V2): the ref as requested, the full SHA linked to
 * GitHub's commit view, the fetch time, and a link to the same page at
 * the requested ref, which a reload follows to a new SHA.
 *
 * `data-live` says whether the view's script may poll for a newer
 * commit here: a page read at a named ref shows that commit only
 * (section 3, "A page read at a named ref does not update").
 */
/** The project-scoped poll a live page's script reads a newer commit
 * from (P2-N057): `/view/<owner>/<repo>/version`, parallel to
 * `treeSkeletonPath`. Kept here, not imported from ./parts.ts, since
 * html.ts is the one module every page and panel imports (./parts.ts
 * imports this file, not the reverse). */
function versionPath(repo: RepoCoordinates): string {
  return `/view/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/version`;
}

/** Where the project select below posts a plain `GET`, to open the
 * chosen project's tree (node P5-N048, criterion 1). Kept here, not
 * imported from ./parts.ts, for the reason `versionPath` above gives. */
export const PROJECT_GO_PATH = "/view/go";

/**
 * The project select every project-scoped page carries at its top
 * (node P5-N048): the deployment's projects, the current one
 * selected, in the same place whether there is one project or several
 * (criterion 2). A plain `GET` form to `PROJECT_GO_PATH`, so choosing
 * another project and pressing the button opens its tree with no
 * script at all; where the view's script runs, it submits the form on
 * `change` too (./appScript.ts), and the button stays, doing nothing
 * extra when clicked (criterion 3).
 */
export function projectSelect(
  projects: readonly Project[],
  current: RepoCoordinates,
): string {
  const options = projects
    .map((p) => {
      const id = `${p.owner}/${p.repo}`;
      const selected = p.owner === current.owner && p.repo === current.repo;
      return `<option value="${escapeHtml(id)}"${selected ? " selected" : ""}>${escapeHtml(id)}</option>`;
    })
    .join("");
  return [
    `<form method="get" action="${PROJECT_GO_PATH}" data-project-select>`,
    '<label for="project-select-input">Project</label>',
    `<select id="project-select-input" name="to">${options}</select>`,
    '<button type="submit">Go</button>',
    "</form>",
  ].join("\n");
}

export function pageHeader(
  commit: PageCommit | ErrorPageCommit,
  selfPath: string,
  newTab = false,
): string {
  const shaAttrs = newTab ? ' target="_blank" rel="noopener"' : "";
  const shaLine =
    commit.sha === undefined
      ? `<p>Commit: <span data-sha>none, the ref did not resolve</span></p>`
      : `<p>Commit: <a href="${escapeHtml(commitUrl(commit, commit.sha))}"${shaAttrs}><code data-sha>${escapeHtml(commit.sha)}</code></a></p>`;
  const reload = viewLink(selfPath, commit.requestedRef);
  const checks = "checks" in commit ? commit.checks : undefined;
  const checksLine =
    checks === undefined
      ? ""
      : checks === null
        ? `<p>Checks: <span data-checks="unavailable">unavailable</span></p>`
        : `<p>Checks: <span class="checks-${escapeHtml(checks.state)}" data-checks="${escapeHtml(checks.state)}">${escapeHtml(checks.state === "none" ? "none ran" : checks.state)}${checks.failing.length > 0 ? `: ${escapeHtml(checks.failing.join(", "))}` : ""}</span></p>`;
  const markerUrl = "markerUrl" in commit ? commit.markerUrl : undefined;
  const markerAttr =
    markerUrl === undefined
      ? ""
      : ` data-marker-url="${escapeHtml(markerUrl)}"`;
  const focusPostPath =
    "focusPostPath" in commit ? commit.focusPostPath : undefined;
  const focusBucketMinutes =
    "focusBucketMinutes" in commit ? commit.focusBucketMinutes : undefined;
  const focusAttr =
    focusPostPath === undefined
      ? ""
      : ` data-focus-post="${escapeHtml(focusPostPath)}" data-focus-bucket-minutes="${escapeHtml(String(focusBucketMinutes ?? 15))}"`;
  const rateLimit =
    "githubRateLimit" in commit ? commit.githubRateLimit : undefined;
  const rateLimitLine =
    rateLimit === undefined
      ? ""
      : rateLimit === null
        ? `<p>GitHub calls left: <span data-github-calls-left="none">not yet read this container</span></p>`
        : `<p>GitHub calls left: <span data-github-calls-left="${rateLimit.remaining}">${rateLimit.remaining} / ${rateLimit.limit}</span>, resets <time data-github-calls-reset="${escapeHtml(rateLimit.resetAt)}">${escapeHtml(rateLimit.resetAt)}</time></p>`;
  // The reading-age line (node P2-N294, criteria 4 and 5): shown only
  // on a page answered from the kept reading, beside the allowance
  // line above, naming when it was taken and its age against this
  // page's own `fetchedAt` (its serving time).
  const readingTakenAt =
    "readingTakenAt" in commit ? commit.readingTakenAt : undefined;
  const readingLine =
    readingTakenAt === undefined
      ? ""
      : `<p>Answered from a reading taken <time data-reading-taken-at="${escapeHtml(readingTakenAt)}">${escapeHtml(readingTakenAt)}</time>, ${escapeHtml(elapsedSince(readingTakenAt, commit.fetchedAt))} old.</p>`;
  return [
    `<header data-live="${commit.requestedRef === undefined}" data-version-path="${escapeHtml(versionPath(commit))}"${markerAttr}${focusAttr}>`,
    `<p>Repository: <code>${escapeHtml(commit.owner)}/${escapeHtml(commit.repo)}</code></p>`,
    refLine(commit.requestedRef, commit.resolvedRef),
    shaLine,
    checksLine,
    `<p>Fetched: <time data-fetched>${escapeHtml(commit.fetchedAt)}</time></p>`,
    rateLimitLine,
    readingLine,
    `<p><a href="${escapeHtml(reload)}">Reload at the requested ref</a></p>`,
    "</header>",
  ].join("\n");
}

/** The one first-party script the view runs (section 3), served at
 * this path by its own route. */
export const VIEW_APP_SCRIPT_PATH = "/view/app.js";

/** The page shell: a viewport meta tag (V12), the one style element,
 * and, on a page that updates itself, the one script element (D085),
 * loaded in `<head>` with `defer` so replacing `<body>`'s content never
 * removes the running script. No inline script, and no third-party
 * one: `script-src 'self'` is all the policy allows (V11). */
export function pageShell(
  title: string,
  body: string,
  options: { script?: boolean; bodyClass?: string } = {},
): string {
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(title)}</title>`,
    `<style>${PAGE_CSS}</style>`,
    options.script
      ? `<script src="${VIEW_APP_SCRIPT_PATH}" defer></script>`
      : "",
    "</head>",
    options.bodyClass
      ? `<body class="${escapeHtml(options.bodyClass)}">`
      : "<body>",
    body,
    "</body>",
    "</html>",
  ].join("\n");
}
