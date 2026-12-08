/**
 * Reads a node's criteria list from its note, by one stated rule
 * (node P5-N091, docs/specs/p5-n091-criteria-table.md, "The rule").
 * It answers either a list — each entry the number as written and
 * the criterion's text — or no list with one of four reasons:
 * `no-criteria-line`, `points-elsewhere`, `numbering`, `over-20`.
 *
 * The one place this rule is written (node P5-N126, docs/specs/
 * p5-n092-criterion-status.md, "The note migration"): called by
 * `criteria_from_notes` to write the `criteria` field, and still by
 * the view for a node that carries none, so that node's panel keeps
 * showing what it showed before the field existed.
 *
 * Notes are not rewritten to fit the rule. The rule fits the notes.
 */

export interface Criterion {
  /** The number exactly as the note wrote it (e.g. "1", "01"). */
  readonly number: string;
  readonly text: string;
}

export type CriteriaReason =
  "no-criteria-line" | "points-elsewhere" | "numbering" | "over-20";

export type CriteriaResult =
  | { readonly kind: "list"; readonly items: readonly Criterion[] }
  | { readonly kind: "none"; readonly reason: CriteriaReason };

const MAX_ITEMS = 20;

/** A line whose whole content is `Criteria`, optionally `**`-wrapped,
 * with optional trailing `.` or `:` and nothing else. */
const FORM_A_HEADING = /^\*{0,2}Criteria\*{0,2}[.:]?$/;

/** A line that begins `Criteria.` or `Criteria:` (optionally
 * `**`-wrapped) and continues `(1)` on the same line. */
const FORM_B_HEADING = /^\*{0,2}Criteria\*{0,2}[.:]\s*\(1\)/;

/** Any `Criteria`-ish line, split into its punctuation and whatever
 * follows, to classify as a heading, a Form B start, or a pointer. */
const CRITERIA_LINE = /^\*{0,2}Criteria\*{0,2}([.:]?)(.*)$/;

/** A Form A item: `N.` or `N)`, leading whitespace allowed. */
const FORM_A_ITEM = /^\s*(\d+)[.)]\s*(.*)$/;

interface RawItem {
  number: string;
  text: string;
}

function validate(items: readonly RawItem[]): CriteriaResult {
  const seen = new Set<number>();
  for (const item of items) {
    seen.add(Number.parseInt(item.number, 10));
  }
  const n = items.length;
  let numberingOk = seen.size === n;
  if (numberingOk) {
    for (let k = 1; k <= n; k++) {
      if (!seen.has(k)) {
        numberingOk = false;
        break;
      }
    }
  }
  if (!numberingOk) return { kind: "none", reason: "numbering" };
  if (n > MAX_ITEMS) return { kind: "none", reason: "over-20" };
  return {
    kind: "list",
    items: items.map((i) => ({ number: i.number, text: i.text })),
  };
}

/** Parses Form A's items starting right after a heading line, by the
 * blank-line rule: a blank line ends the list unless, skipping
 * further blanks, another item line follows, and any other
 * non-blank line joins the item above it with one space. Answers no
 * items when the heading is not followed by a first item at all. */
function parseFormA(lines: readonly string[], start: number): RawItem[] {
  const items: RawItem[] = [];
  let i = start;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === "") {
      let j = i + 1;
      while (j < lines.length && lines[j]!.trim() === "") j++;
      if (j >= lines.length || !FORM_A_ITEM.test(lines[j]!)) break;
      i = j;
      continue;
    }
    const m = FORM_A_ITEM.exec(line);
    if (m) {
      items.push({ number: m[1]!, text: m[2]!.trim() });
      i++;
      continue;
    }
    if (items.length === 0) break;
    items[items.length - 1]!.text += ` ${line.trim()}`;
    i++;
  }
  return items;
}

/** Parses Form B's one paragraph, from its heading line to the first
 * blank line after it: the items are the `(N)` markers in that
 * paragraph, each running to the next marker or the paragraph's end. */
function parseFormB(lines: readonly string[], start: number): RawItem[] {
  let end = start + 1;
  while (end < lines.length && lines[end]!.trim() !== "") end++;
  const paragraph = lines
    .slice(start, end)
    .map((l) => l.trim())
    .join(" ");
  const markers = [...paragraph.matchAll(/\((\d+)\)/g)];
  const items: RawItem[] = [];
  for (let k = 0; k < markers.length; k++) {
    const marker = markers[k]!;
    const from = marker.index + marker[0].length;
    const to =
      k + 1 < markers.length ? markers[k + 1]!.index : paragraph.length;
    items.push({ number: marker[1]!, text: paragraph.slice(from, to).trim() });
  }
  return items;
}

/** Reads a node's note for its criteria list, by the rule the
 * specification states: Form A, Form B, a pointer line, or none. */
export function criteriaOf(note: string | null): CriteriaResult {
  if (!note) return { kind: "none", reason: "no-criteria-line" };
  const lines = note.split("\n");
  let sawPointer = false;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (trimmed === "") continue;
    if (FORM_A_HEADING.test(trimmed)) {
      const items = parseFormA(lines, i + 1);
      if (items.length > 0) return validate(items);
      continue;
    }
    if (FORM_B_HEADING.test(trimmed)) {
      const items = parseFormB(lines, i);
      if (items.length > 0) return validate(items);
      continue;
    }
    const m = CRITERIA_LINE.exec(trimmed);
    if (m && m[2]!.trim() !== "") {
      sawPointer = true;
    }
  }
  return {
    kind: "none",
    reason: sawPointer ? "points-elsewhere" : "no-criteria-line",
  };
}
