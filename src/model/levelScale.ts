/**
 * The five-level meanings of a node's `complexity` and the `value` it
 * delivered (P5-N121, criterion 3): one table per scale, quoted
 * verbatim from majodali/project-orchestrator at commit
 * `6b6b4bca1a864178dcc4ef77f6ab00852126f67a` on `main` (2026-12-08),
 * docs/plans/p5-n121-lead-time-correlation.md, parts 2 and 3 (RU-015's
 * provenance line, for text this project cannot generate across a
 * repository boundary). That plan carries the scales until child 3 of
 * P5-N121 carries them into docs/process/state-model.md, the page the
 * owner's own refusal names (`levelProblem`, schema.ts); re-verify
 * this table against that page once it lands there, and move this
 * comment's citation to it.
 *
 * Kept in one place and cited, never restated: the view's one picker
 * (the owner's value rating, `src/view/nodePanel.ts`) reads
 * `VALUE_LEVELS` for its labels rather than typing the five lines
 * again.
 */

import { LEVEL_MAX, LEVEL_MIN, type LevelScaleEntry } from "./schema.js";

export const COMPLEXITY_LEVELS: readonly LevelScaleEntry[] = [
  { level: 1, meaning: "One file or one setting, no design left to make." },
  {
    level: 2,
    meaning: "One component, a design already settled, tests already shaped.",
  },
  {
    level: 3,
    meaning:
      "A design decision of its own, or two components changed together.",
  },
  {
    level: 4,
    meaning:
      "A design decision with alternatives to weigh, or a change across repositories.",
  },
  {
    level: 5,
    meaning:
      "A new mechanism, or a change whose shape is not known until work starts.",
  },
];

export const VALUE_LEVELS: readonly LevelScaleEntry[] = [
  { level: 1, meaning: "Nothing would be missed if it had not been done." },
  { level: 2, meaning: "A small convenience, or a tidying the owner noticed." },
  { level: 3, meaning: "Work the owner asked for, worth what it cost." },
  {
    level: 4,
    meaning: "Work that removed a recurring cost or a standing risk.",
  },
  { level: 5, meaning: "Work that changed what the project can do." },
];

// Both tables run the full bound, in order, with no gap — the shape
// `levelProblem` (schema.ts) refuses anything outside.
for (const table of [COMPLEXITY_LEVELS, VALUE_LEVELS]) {
  for (let i = 0; i < table.length; i += 1) {
    if (table[i]!.level !== LEVEL_MIN + i) {
      throw new Error(
        `level scale out of order or incomplete: ${table[i]!.level}`,
      );
    }
  }
  if (table.length !== LEVEL_MAX - LEVEL_MIN + 1) {
    throw new Error(`level scale does not run ${LEVEL_MIN} to ${LEVEL_MAX}`);
  }
}
