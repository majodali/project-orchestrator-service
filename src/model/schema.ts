/**
 * The planning/execution model, schema version 0 (the rebuild plan,
 * majodali/project-orchestrator docs/plans/rebuild.md, "The data
 * model"). One file per managed project, `orchestration/state.json`,
 * holding nodes, tasks and decisions. This schema is the type's
 * definition; the Markdown registers are renderings of the file.
 *
 * Deliberately small: resources, verification evidence and
 * multi-project state are later schema versions, added when the view
 * or the loop needs them.
 */

import { z } from "zod";

export const SCHEMA_VERSION = 0;

/** The node lifecycle (docs/process/plan-model.md) plus `parked`: kept
 * in the plan and not planned further. */
export const STAGES = [
  "identified",
  "planned",
  "specified",
  "broken-down",
  "executing",
  "verifying",
  "done",
  "parked",
] as const;
export type Stage = (typeof STAGES)[number];

/** The step a task serves. */
export const STEPS = [
  "plan",
  "specify",
  "break down",
  "execute",
  "verify",
] as const;
export type Step = (typeof STEPS)[number];

export const COST_SOURCES = ["transcript", "headless", "reported"] as const;
export type CostSource = (typeof COST_SOURCES)[number];

export const TASK_STATUSES = [
  "open",
  "closed",
  "blocked",
  "stale",
  "needs-judgment",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** A `task_progress` note's bound (P2-N271, specification §6). */
export const TASK_PROGRESS_NOTE_MAX_CHARS = 200;

/** The three ways a task is taken (CLAUDE.md, Delegated tasks;
 * docs/process/how-we-work.md, The three ways a task is taken):
 * `"service"`, run by the service's own fire; `"assistant"`, worked
 * by the attached assistant; `"delegated"`, a session the assistant
 * started on a brief. */
export const TAKEN_VALUES = ["service", "assistant", "delegated"] as const;
export type Taken = (typeof TAKEN_VALUES)[number];

/** Stages a node with children may hold (invariant 3). */
export const INTERIOR_STAGES: ReadonlySet<Stage> = new Set([
  "broken-down",
  "verifying",
  "done",
  "parked",
]);

/** Terminal stages: a node here is neither actionable nor waiting. */
export const TERMINAL_STAGES: ReadonlySet<Stage> = new Set(["done", "parked"]);

/** An outcome is one sentence of at most this many words (invariant 4). */
export const OUTCOME_MAX_WORDS = 40;
/** A task summary is at most this many words. Imported narrative goes
 * in `notes`, which is unbounded and null for tool-written tasks. */
export const SUMMARY_MAX_WORDS = 60;
/** A decision's own summary (P5-N051, criterion 1) is at most this
 * many characters: a plain sentence for the node panel's open-
 * decisions list, in place of the question's own first sentence cut
 * at the same bound when none is given. */
export const DECISION_SUMMARY_MAX_CHARS = 200;
/** A title has at least this many words (invariant 4). Titles are read
 * in their tree, so two words can be enough: "Sequence mode". */
export const TITLE_MIN_WORDS = 2;

export const NODE_ID = /^P\d+-N\d+$/;
export const TASK_ID = /^T\d{3,}$/;
export const DECISION_ID = /^(?:D\d{3,}|RU-\d{3,})$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
/** `owner/repo#123`. */
const PULL_REQUEST = /^[\w.-]+\/[\w.-]+#\d+$/;

const date = z.string().regex(DATE, "a date, YYYY-MM-DD");
const timestamp = z
  .string()
  .regex(TIMESTAMP, "a UTC timestamp, YYYY-MM-DDThh:mm:ssZ");
const nodeId = z.string().regex(NODE_ID, "a node identifier, P<plan>-N<seq>");
const decisionId = z
  .string()
  .regex(DECISION_ID, "a decision identifier, Dnnn or RU-nnn");
const taskIdField = z.string().regex(TASK_ID, "a task identifier, Tnnn");

export const holdSchema = z.object({
  kind: z.enum(["gated", "blocked"]),
  reason: z.string().min(1),
});
export type Hold = z.infer<typeof holdSchema>;

/** A work node is the plan's; a check node is the verification of its
 * parent, added by the loop when the parent enters `verifying` and
 * hidden unless it fails, is in flight or is selected (the rebuild
 * plan, milestone 5). */
export const NODE_KINDS = ["work", "check"] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

/** A fence's name (P6-N005, Named fences: the registry). */
export const FENCE_NAME = /^[a-z0-9][a-z0-9-]{1,47}$/;
const fenceName = z
  .string()
  .regex(FENCE_NAME, "a fence name, ^[a-z0-9][a-z0-9-]{1,47}$");

/** The three roles a fence's `roles` may name (docs/specs/
 * p6-n005-fence-in-the-service.md, Role names). */
export const FENCE_ROLES = ["planner", "implementer", "reviewer"] as const;
export type FenceRole = (typeof FENCE_ROLES)[number];

/** An `acceptanceCheck` path's syntax: the fence's own
 * (`fencePatternProblem`), narrowed by refusing a leading `!` — an
 * acceptance check carries no exclusions, so the disjointness rule
 * has one side to read (docs/plans/p6-n006-acceptance-check-on-a-node.md,
 * The field). */
export function acceptanceCheckPathProblem(pattern: string): string | null {
  if (pattern.startsWith("!")) {
    return `a pattern must not start with !: an acceptance check carries no exclusions (${pattern})`;
  }
  return fencePatternProblem(pattern);
}

const acceptanceCheckPath = z.string().superRefine((value, ctx) => {
  const problem = acceptanceCheckPathProblem(value);
  if (problem !== null) ctx.addIssue({ code: "custom", message: problem });
});

/** A node's `acceptanceCheck` (the plan, The field): `paths`, 1 to 100
 * patterns in the fence's syntax with no leading `!`; `command`, one
 * command line, 1 to 500 characters, run complete as written from the
 * root of a checkout of the node's repository, the reviewer adding no
 * argument; `note`, optional, at most 500 characters, what the output
 * means. */
export const acceptanceCheckSchema = z.object({
  paths: z.array(acceptanceCheckPath).min(1).max(100),
  command: z.string().min(1).max(500),
  note: z.string().min(1).max(500).nullable().optional(),
});
export type AcceptanceCheck = z.infer<typeof acceptanceCheckSchema>;

/** A node's criterion id: at most this many characters (longest
 * today 2), as `src/model/criteriaFromNote.ts`'s rule reads it. */
export const CRITERION_ID_MAX_CHARS = 8;
/** A criterion's text: at most this many characters (longest today
 * 560, P2-N218). */
export const CRITERION_TEXT_MAX_CHARS = 2000;
/** A node's `criteria`: at most this many entries. */
export const CRITERIA_MAX_ENTRIES = 20;
/** A criterion's `test`: at most this many characters (docs/specs/
 * p5-n128-test-result-on-a-criterion.md, The field). */
export const CRITERION_TEST_MAX_CHARS = 200;

/** A node's `questions`: 1 to this many entries, each at most
 * `QUESTION_MAX_CHARS` characters (P6-N009, child A2). */
export const QUESTIONS_MIN_ENTRIES = 1;
export const QUESTIONS_MAX_ENTRIES = 10;
export const QUESTION_MAX_CHARS = 200;

/** One entry of a node's `criteria` (docs/specs/
 * p5-n092-criterion-status.md, The field; docs/specs/
 * p5-n128-test-result-on-a-criterion.md, The field): `id`, the number
 * as written, unique within the node (invariant 19); `text`, the
 * criterion; `test`, optional, the name of the automated test that
 * implements the criterion, as that test's own framework names it —
 * absent reads as absent, so no state file is migrated. No status
 * lives here: a verdict belongs to a verification and a test result
 * to a run. */
export const criterionSchema = z.object({
  id: z.string().min(1).max(CRITERION_ID_MAX_CHARS),
  text: z.string().min(1).max(CRITERION_TEXT_MAX_CHARS),
  test: z.string().min(1).max(CRITERION_TEST_MAX_CHARS).optional(),
});
export type Criterion = z.infer<typeof criterionSchema>;

/** Where a node's `complexity` and `value` levels are read from: an
 * `estimate` entered by hand, or a reading from a project's target
 * domain model (P5-N121, criterion 14). Nothing in this service
 * writes `"model"`: no project carries one yet; the value exists so
 * that one that gains a model fills the same field, on either
 * scale, with no schema change. */
export const LEVEL_BASIS = ["estimate", "model"] as const;
export type LevelBasis = (typeof LEVEL_BASIS)[number];

export const LEVEL_MIN = 1;
export const LEVEL_MAX = 5;

/** The scale `complexity` and `value` share is fixed by the five
 * levels of docs/process/state-model.md (P5-N121, criterion 3): the
 * owner's page carries their meanings; this names only where a level
 * outside the bound is refused to. */
export const LEVEL_SCALE_PAGE = "docs/process/state-model.md";

/** Why a `complexity` or `value` level is refused: not an integer 1
 * to 5, the scale `LEVEL_SCALE_PAGE` fixes (P5-N121, criterion 3). */
export function levelProblem(level: number): string | null {
  if (!Number.isInteger(level) || level < LEVEL_MIN || level > LEVEL_MAX) {
    return (
      `a level must be an integer ${LEVEL_MIN} to ${LEVEL_MAX}, the scale ` +
      `${LEVEL_SCALE_PAGE} fixes (${level} is not)`
    );
  }
  return null;
}

const level = z.number().superRefine((value, ctx) => {
  const problem = levelProblem(value);
  if (problem !== null) ctx.addIssue({ code: "custom", message: problem });
});

/** A node's `complexity` (P5-N121, criterion 1): the planner's
 * estimate of the work, before it starts — `level`, 1 to 5; `basis`;
 * `at`; and `by`, the task that set it, or the literal `"owner"` for
 * the owner's own write (D662 on P5-N121). Absent until first
 * written, as `added` is. */
export const complexitySchema = z
  .object({
    level,
    basis: z.enum(LEVEL_BASIS),
    at: timestamp,
    by: z.union([taskIdField, z.literal("owner")]),
  })
  .strict();
export type Complexity = z.infer<typeof complexitySchema>;

/** A node's `value` (P5-N121, criterion 2): what the owner judged its
 * outcome worth, the same four fields as `complexity`, `by` always
 * the literal `"owner"` — a session's write stands under no task.
 * Absent until first written. */
export const valueSchema = z
  .object({
    level,
    basis: z.enum(LEVEL_BASIS),
    at: timestamp,
    by: z.literal("owner"),
  })
  .strict();
export type Value = z.infer<typeof valueSchema>;

/** What a caller gives to set `complexity` or `value`: `level` and
 * `basis` only — `at` and `by` are the write's own (P5-N121,
 * criteria 1, 2). Shared by `node_update` and `task_close`. */
export const levelInputSchema = z
  .object({
    level,
    basis: z.enum(LEVEL_BASIS),
  })
  .strict();
export type LevelInput = z.infer<typeof levelInputSchema>;

/** One row of a level scale's meanings (`src/model/levelScale.ts`),
 * read by the view's picker rather than restated there (criterion 3). */
export interface LevelScaleEntry {
  level: number;
  meaning: string;
}

/** The three points a node names custom tools at (docs/plans/
 * p6-n007-tool-points-on-a-node.md, The three points). */
export const TOOL_POINTS = ["beforeClose", "atVerify", "afterMerge"] as const;
export type ToolPoint = (typeof TOOL_POINTS)[number];

/** A tool run's verdict (P6-N007, child A2; docs/specs/
 * p6-n007-tool-points-in-the-service.md, Criteria of child A2,
 * criterion 7): `passed` or `failed` from a completed workflow run's
 * `conclusion`; `none` or `unread`, A4's own closes (P6-N059) for a
 * run never found or still running past its bound. Canonical here, as
 * `ToolPoint` is: `src/toolRun/ledger.ts` imports it rather than
 * defining its own. */
export const TOOL_RUN_VERDICTS = [
  "passed",
  "failed",
  "none",
  "unread",
] as const;
export type ToolRunVerdict = (typeof TOOL_RUN_VERDICTS)[number];

/** A workflow file name a tool point names, no path separator: the
 * service composes `.github/workflows/<name>` (the plan, The field).
 * A name carrying a path separator, or otherwise off the pattern, is
 * refused naming the name and the pattern. */
export const TOOL_WORKFLOW_NAME = /^[A-Za-z0-9._-]+\.ya?ml$/;

export function toolNameProblem(name: string): string | null {
  if (!TOOL_WORKFLOW_NAME.test(name)) {
    return `a workflow file name must match ${TOOL_WORKFLOW_NAME}, carrying no path separator (${name})`;
  }
  return null;
}

const toolWorkflowName = z
  .string()
  .min(1)
  .max(100)
  .superRefine((value, ctx) => {
    const problem = toolNameProblem(value);
    if (problem !== null) ctx.addIssue({ code: "custom", message: problem });
  });

/** One tool point's own list: 0 to 5 workflow file names. Absent (not
 * given) takes the project's default for that point; given, even
 * empty, takes none (the plan, The field). */
const toolPointList = z.array(toolWorkflowName).max(5).optional();

/** A node's `tools` (the plan, The field): an object of the three
 * points, each absent or a list of workflow file names. `.strict()`
 * so a key outside the three is refused rather than silently kept. */
export const toolsSchema = z
  .object({
    beforeClose: toolPointList,
    atVerify: toolPointList,
    afterMerge: toolPointList,
  })
  .strict();
export type Tools = z.infer<typeof toolsSchema>;

export const nodeSchema = z.object({
  id: nodeId,
  kind: z.enum(NODE_KINDS).default("work"),
  /** Says what the node delivers. Shown beside the identifier everywhere. */
  title: z.string().min(1),
  /** One sentence. Required from `planned` on (invariant 4). */
  outcome: z.string().min(1).nullable(),
  stage: z.enum(STAGES),
  parent: nodeId.nullable(),
  /** The repository this node's work is claimed from and its pull
   * request opened in: `owner/name`, or null for the project's
   * coordinating repository (P2-N055, design 3, S3). Not necessarily
   * a project: a repository can hold no state file of its own. */
  repository: z
    .string()
    .regex(/^[\w.-]+\/[\w.-]+$/, "owner/name")
    .nullable()
    .default(null),
  /** The fence this node's work is checked against at an execute
   * close (P6-N005, child A2): null, or the name of a fence in
   * `fences`. Written at the specify close, and by `node_add` and
   * `node_update`; counts as the node's scope. Absent reads as null,
   * and nothing migrates the file (`.optional()` with no default). */
  fence: fenceName.nullable().optional(),
  /** A node's acceptance check (docs/plans/
   * p6-n006-acceptance-check-on-a-node.md, The field): null, or paths
   * plus a command, the reviewer's own, never the service's. Written
   * at the specify close, and by `node_add` and `node_update`; counts
   * as the node's scope, like `fence`. Absent reads as null, and
   * nothing migrates the file (`.optional()` with no default). */
  acceptanceCheck: acceptanceCheckSchema.nullable().optional(),
  /** A node's criteria (docs/specs/p5-n092-criterion-status.md, The
   * field): absent, or 0 to `CRITERIA_MAX_ENTRIES` entries, each an
   * `id` unique within the node (invariant 19, not a schema
   * refinement, so the finding can name the node) and a `text`.
   * Written by `task_close` on a `plan` or `specify` step, beside
   * `docs`, `title`, `outcome`, `fence` and `next`, and by `node_add`
   * and `node_update` under an open task; counts as the node's scope.
   * `.optional()` with no default, so no existing record migrates and
   * a file without the key validates. */
  criteria: z.array(criterionSchema).max(CRITERIA_MAX_ENTRIES).optional(),
  /** The planner's complexity estimate (P5-N121, criterion 1): absent
   * until first written. Written by `task_close` on a `plan` or
   * `specify` step, and by `node_update` under a task while the
   * node's stage is `identified`, `planned` or `specified` — a write
   * under a task at any later stage is refused, naming the stage
   * (criterion 4); the owner's own write (no task) is never refused
   * (D662). Not part of the node's scope (`scopeOf`), as `budget` and
   * `mergeRule` are not (criterion 17). `.optional()` with no
   * default, so no existing record migrates and a file without the
   * key validates. */
  complexity: complexitySchema.optional(),
  /** The owner's rating of what the node delivered (P5-N121,
   * criterion 2): absent until first written. Written only by the
   * owner — the view's one control, or `node_update` with
   * `ownerInstruction` — and only while the node's stage is
   * `verifying` or `done`; a session's write under a task is refused
   * (criterion 5). Not part of the node's scope, as `complexity` is
   * not (criterion 17). `.optional()` with no default. */
  value: valueSchema.optional(),
  /** A node's questions (P6-N009, child A2): absent, or 1 to
   * `QUESTIONS_MAX_ENTRIES` strings of at most `QUESTION_MAX_CHARS`
   * characters each — what a higher review (the check node of a
   * parent with work children) reads the node against, in place of
   * criteria. Written at the specify close, beside `fence`,
   * `acceptanceCheck`, `docs` and `next`, and by `node_add` and
   * `node_update` under an open task; counts as the node's scope.
   * `.optional()` with no default, so no existing record migrates and
   * a file without the key validates. */
  questions: z
    .array(z.string().min(1).max(QUESTION_MAX_CHARS))
    .min(QUESTIONS_MIN_ENTRIES)
    .max(QUESTIONS_MAX_ENTRIES)
    .optional(),
  /** A node's custom tools (docs/plans/p6-n007-tool-points-on-a-node.md,
   * The field; P6-N007, child A1): null, or an object of the three
   * tool points, each absent or a list of workflow file names. A
   * point absent takes the project's own default for it, read from
   * `orchestration/orchestrator.json`'s `tools` section; a point
   * given empty takes none. Written at the specify close, and by
   * `node_add` and `node_update`, as for `fence` and
   * `acceptanceCheck`; counts as the node's scope. Absent reads as
   * null, and nothing migrates the file (`.optional()` with no
   * default). */
  tools: toolsSchema.nullable().optional(),
  /** Nodes this one waits for. Sibling order implies nothing. */
  after: z.array(nodeId),
  hold: holdSchema.nullable(),
  /** How the node starts once it is ready: `auto`, the loop takes it
   * (the default); `approve`, it waits for the owner's go-ahead and
   * counts as waiting on the owner (owner, 2026-11-10). */
  start: z.enum(["auto", "approve"]).default("auto"),
  /** Which step a `specified` node offers next: `execute` (the
   * default) offers `execute` and `break down`; `break down` offers
   * only that, to a planner (P2-N071, design 1). Set by `task_close`
   * on a `plan` or `specify` step, or corrected by `node_update`.
   * Defaulted like `start` and `repository`, so a state file without
   * the key validates and the first write after it materialises
   * `"nextStep": "execute"` on every node (P2-N071, F9). */
  nextStep: z.enum(["execute", "break down"]).default("execute"),
  docs: z.object({
    plan: z.string().min(1).nullable(),
    spec: z.string().min(1).nullable(),
  }),
  /** When the node was added (P5-N101, child 4, "Lead time"):
   * `.optional()` with no default, written only by `node_add`, so a
   * node added before this field existed reads as absent rather than
   * a false `null` (RU-019 answers that gap at the measure, not here). */
  added: timestamp.optional(),
  /** The date the node reached `done`, when known. */
  done: date.nullable(),
  /** Short free text: dates, gate facts, what the register line carried
   * beyond title and links. Rendered in the plan, never parsed. */
  note: z.string().nullable(),
  /** The run's stop condition (docs/process/runs.md): at least one of
   * a pull-request count or a date, never neither. Set and cleared by
   * `node_add` and `node_update`, which refuse a budgeted ancestor or
   * descendant (no node may nest under another's run); not part of a
   * node's scope (`scopeOf`), so raising it alone closes no open task.
   * `.optional()` with no default, so it materialises on no existing
   * record (P6-N010, F5). */
  budget: z
    .object({
      pullRequests: z.number().int().positive().nullable(),
      until: date.nullable(),
    })
    .refine((b) => b.pullRequests !== null || b.until !== null, {
      message: "a budget needs pullRequests, until, or both, not neither",
    })
    .optional(),
  /** Raises the bar a `verify` close's done move and merge wait on,
   * past the project's own setting (docs/process/merging.md):
   * `on-green`, the ordinary automatic finish, or `owner-approves`,
   * which defers both until the owner accepts the review, a noticed
   * hand merge, or the owner's instruction. `.optional()` with no
   * default, so it materialises on no existing record (P6-N008,
   * criterion 1). Not part of the node's scope (`scopeOf`). */
  mergeRule: z.enum(["on-green", "owner-approves"]).optional(),
  /** The `execute` step's own estimate, in whole minutes, 1 to 1440
   * (P2-N271, specification §3): advisory, like `budget` and
   * `mergeRule`, so it is not part of `scopeOf` and re-estimating a
   * node does not close another session's open task as a changed
   * scope. Set by `node_update` under an open task or the owner's
   * instruction, and by a `plan` or `specify` `task_close` at
   * `closed`, beside `title`, `outcome` and `docs`. `.optional()` with
   * no default, so it materialises on no existing record and no state
   * file is migrated. */
  estimateMinutes: z.number().int().min(1).max(1440).optional(),
});
export type Node = z.infer<typeof nodeSchema>;

export const taskSchema = z.object({
  id: z.string().regex(TASK_ID, "a task identifier, Tnnn"),
  node: nodeId,
  step: z.enum(STEPS),
  status: z.enum(TASK_STATUSES),
  role: z.string().min(1).nullable(),
  model: z.string().min(1).nullable(),
  /** The session that ran the task, its own name or identifier, as
   * given to `task_open` (whoever claimed it): never changed at
   * close. Null for a task opened before this field, and for one
   * written by the importer. The panel and the task page link it
   * when it names a Claude session (X7, docs/specs/p5-n003-view-target-form.md). */
  session: z.string().min(1).nullable().default(null),
  tokens: z.object({
    in: z.number().int().nonnegative().nullable(),
    out: z.number().int().nonnegative().nullable(),
    /** Tokens read from and written to the prompt cache, when the
     * cost was measured (owner, 2026-11-11). Absent otherwise. */
    cacheRead: z.number().int().nonnegative().optional(),
    cacheWrite: z.number().int().nonnegative().optional(),
  }),
  /** Where the token counts came from: `transcript`, summed by the
   * repository's hook from the session transcript; `headless`, the
   * result of a headless run; `reported`, given by the session at
   * `task_close`. Absent for tasks with no measured cost. */
  costSource: z.enum(COST_SOURCES).optional(),
  opened: timestamp.nullable(),
  closed: timestamp.nullable(),
  /** The commit the task was opened on: `task_close` reads the node
   * there to tell a changed scope (milestone 5). Null for tasks
   * written before the loop. */
  base: z.string().min(1).nullable().default(null),
  /** The commit the result landed at, when known. For an `execute`
   * task closed `closed` with a pull request, the service sets it to
   * that pull request's head at the close (owner, 2026-11-16): a
   * merge refuses a head that has moved since, because the later
   * commits belong to no task. */
  ref: z.string().min(1).nullable(),
  pr: z.string().regex(PULL_REQUEST, "owner/repo#number").nullable(),
  /** What the task delivered, in at most SUMMARY_MAX_WORDS words. */
  summary: z.string().min(1).nullable(),
  /** Imported narrative (the Cost log's note). Null for tasks the tools
   * write. */
  notes: z.string().min(1).nullable(),
  /** Document paths to set when the pull requests of this task's node
   * merge (P4-N031, 2026-11-17): a task that moves a linked document
   * clears the node's path first, so that its pull request may move
   * the file, and names the new path here. Absent on other tasks. */
  docsOnMerge: z
    .array(
      z.object({
        node: nodeId,
        plan: z.string().min(1).optional(),
        spec: z.string().min(1).optional(),
      }),
    )
    .optional(),
  /** Which of the three ways took the task (P5-N010). Set at
   * `task_open` and never after: given directly, or, when the call
   * gives none, `"service"` when a `fired` or `fired-session` journal
   * event for the node and step precedes the claim. Absent on a task
   * opened before this field existed. */
  taken: z.enum(TAKEN_VALUES).optional(),
  /** The files or the report this task showcases (P5-N056), set at
   * `task_close`: titles and paths only, never a file's content.
   * Absent on a task with no showcase. */
  showcase: z.lazy(() => showcaseSchema).optional(),
  /** What a verify close found (P6-N011, criterion 7): each a kind
   * from the project's settings-fixed set and one line of text.
   * Written only by `task_close` on a `verify` step; absent on a task
   * with none, or on any other step. Neither passes nor fails the
   * verification. */
  findings: z.lazy(() => findingsSchema).optional(),
  /** What a verify close's command printed, on a node with an
   * acceptance check (docs/plans/p6-n006-acceptance-check-on-a-node.md,
   * The refusals at two closes): written only by `task_close` on a
   * `verify` step; absent on a task with none, or on any other step. */
  acceptance: z.lazy(() => acceptanceRecordSchema).optional(),
  /** Set true when a `blocked` or `needs-judgment` verify close on a
   * node with an acceptance check carries no `acceptance` (P6-N006,
   * child A2, criterion 11): the absence is noted rather than missed,
   * without refusing the close. Absent on any other task. */
  acceptanceAbsent: z.literal(true).optional(),
  /** A verify close's per-criterion verdicts (docs/specs/
   * p5-n092-criterion-status.md, The verdict): 0 to
   * `CRITERIA_MAX_ENTRIES` entries, each an id of the verified node's
   * `criteria`, a verdict and optional text. Written only by
   * `task_close` on a `verify` step; absent on a task with none, or
   * on any other step. On a node with criteria, `closed` carries one
   * for every criterion, every one `met`; `blocked` carries at least
   * one `not-met`. Neither passes nor fails the verification itself,
   * as `findings` does not. */
  verdicts: z.lazy(() => verdictsSchema).optional(),
  /** Set true when a `blocked` or `needs-judgment` verify close on a
   * node whose `criteria` is present and non-empty carries no
   * `verdicts` (the specification, The verdict): the absence is noted
   * rather than missed, without refusing the close, as
   * `acceptanceAbsent` is. Absent on any other task. */
  verdictsAbsent: z.literal(true).optional(),
  /** Each effective `atVerify` tool's result, read at a `verify`
   * close (P6-N007, child A3, criteria 4, 5 and 9): recorded and
   * named in the close's answer whichever way a verdict falls (D610),
   * and read back here by `plan_read`, `task_open` and `task_next`.
   * Written only by `task_close` on a `verify` step; absent on a task
   * with none, or on any other step. Never refuses the close. */
  toolRuns: z
    .lazy(() => z.array(toolRunResultSchema).max(TOOL_RUN_RESULT_MAX_ENTRIES))
    .optional(),
  /** A verify close's per-criterion test results (docs/specs/
   * p5-n128-test-result-on-a-criterion.md, What the close records):
   * read from the verified node's effective `atVerify` tool runs,
   * keyed by the test each criterion names. Written only by
   * `task_close` on a `verify` step; absent on a task with none, or
   * on any other step — a node whose criteria name no test records
   * none, nor does a node with no effective `atVerify` tool. Never
   * refuses the close, whichever way a test's result falls (RU-019,
   * D610). */
  testResults: z.lazy(() => testResultsSchema).optional(),
  /** The pull request that replaced this task's own (P2-N255): the
   * `owner/repo#number` of a later execute close's pull request on
   * the same node, in the same repository, once the service has
   * taken this one out of the node's merge set and closed it on
   * GitHub. Absent reads as not superseded; no state file is
   * migrated. Written only by `task_close` on an `execute` step,
   * never by a session's own call, never cleared, and never written
   * on a task whose `pr` is null. */
  supersededBy: z.string().regex(PULL_REQUEST, "owner/repo#number").optional(),
  /** The task's own progress report (P2-N271, specification §4),
   * replaced whole by each `task_progress` write, never appended to,
   * so state growth is one object per task and the journal keeps the
   * history. Absent until the first report. */
  lastUpdate: z
    .object({
      at: timestamp,
      note: z.string().min(1).max(TASK_PROGRESS_NOTE_MAX_CHARS),
      etaAt: timestamp.nullable(),
    })
    .optional(),
  /** The deadline a stale close passed, written only there (P2-N271,
   * specification §4): the refusal a woken session meets names it
   * without a second read of the journal or the settings. Absent on
   * a task closed any other way. */
  staleDeadline: timestamp.optional(),
});
export type Task = z.infer<typeof taskSchema>;

/** At most this many showcase entries on one task (P5-N056, criterion 1). */
export const SHOWCASE_MAX_ENTRIES = 12;

/** Why a showcase entry's path is refused (P5-N056, criterion 1): empty,
 * absolute, or leaving the repository by a `..` segment. Whether the
 * path is actually in the pull request's tree at its head is read from
 * GitHub, not decided here. */
export function showcasePathProblem(path: string): string | null {
  if (path.length === 0) return "a showcase path must not be empty";
  if (path.startsWith("/")) return "a showcase path must not be absolute";
  if (path.split("/").includes("..")) {
    return "a showcase path must not leave the repository";
  }
  return null;
}

const showcasePath = z.string().superRefine((value, ctx) => {
  const problem = showcasePathProblem(value);
  if (problem !== null) ctx.addIssue({ code: "custom", message: problem });
});

/** One showcase entry: a title and a path in one of the task's pull
 * requests' repositories (P5-N056, criterion 1). */
export const showcaseEntrySchema = z.object({
  title: z.string().min(1),
  path: showcasePath,
  /** Marks this entry the task's report; at most one per task. */
  report: z.boolean().optional(),
});
export type ShowcaseEntry = z.infer<typeof showcaseEntrySchema>;

/** A task's showcase (P5-N056, criterion 1): at most
 * `SHOWCASE_MAX_ENTRIES` entries, at most one of them the report. No
 * file is copied here — titles and paths only (criterion 6); the
 * content is always read from GitHub at the task's commit. */
export const showcaseSchema = z
  .array(showcaseEntrySchema)
  .max(SHOWCASE_MAX_ENTRIES)
  .superRefine((entries, ctx) => {
    if (entries.filter((e) => e.report).length > 1) {
      ctx.addIssue({
        code: "custom",
        message: "at most one showcase entry is the report",
      });
    }
  });

/** At most this many finding entries on one task's verify close
 * (P6-N011, criterion 7). */
export const FINDING_MAX_ENTRIES = 20;

/** At most this many characters in one finding's line of text. */
export const FINDING_TEXT_MAX_CHARS = 200;

/** One finding a verify close carries: a kind from the project's
 * settings-fixed set (checked against that set by the caller, not
 * here — this schema takes any non-empty string) and one line of
 * text. */
export const findingEntrySchema = z.object({
  kind: z.string().min(1),
  text: z.string().min(1).max(FINDING_TEXT_MAX_CHARS),
});
export type FindingEntry = z.infer<typeof findingEntrySchema>;

/** A verify close's findings (P6-N011, criterion 7): at most
 * `FINDING_MAX_ENTRIES` entries. A close with none is accepted and
 * counted as none, on every status. */
export const findingsSchema = z
  .array(findingEntrySchema)
  .max(FINDING_MAX_ENTRIES);

/** A criterion verdict (docs/specs/p5-n092-criterion-status.md, The
 * verdict): a reviewer's judgement on one criterion at a verify
 * close. `met` is the only verdict a `closed` close may carry for any
 * criterion; `not-met` is what a `blocked` close needs at least one
 * of; `not-assessed` is neither. */
export const VERDICTS = ["met", "not-met", "not-assessed"] as const;
export type Verdict = (typeof VERDICTS)[number];

/** One entry of a verify close's `verdicts` (the specification, The
 * verdict): `id`, one of the verified node's `criteria` ids; `verdict`,
 * the judgement; `text`, optional, the bound `findings` uses. */
export const verdictEntrySchema = z.object({
  id: z.string().min(1).max(CRITERION_ID_MAX_CHARS),
  verdict: z.enum(VERDICTS),
  text: z.string().min(1).max(FINDING_TEXT_MAX_CHARS).optional(),
});
export type VerdictEntry = z.infer<typeof verdictEntrySchema>;

/** A verify close's `verdicts` (the specification, The verdict): at
 * most `CRITERIA_MAX_ENTRIES` entries, the same bound the verified
 * node's own `criteria` carries. */
export const verdictsSchema = z
  .array(verdictEntrySchema)
  .max(CRITERIA_MAX_ENTRIES);

/** At most this many entries a task's `faults` carries at close
 * (P5-N111, criterion 4): the same shape `findings` already uses, one
 * kind and one line of text, but fewer — a session's own account of
 * friction, not a reviewer's checklist. */
export const FAULT_MAX_ENTRIES = 5;

/** A task's `faults` at close (P5-N111, criterion 4): at most
 * `FAULT_MAX_ENTRIES` entries, shaped as `findings` is. Never stored
 * on the task itself — each becomes one improvement entry in the same
 * commit, with `source: "session"` and the task's node as its place;
 * a close with none is accepted and counted as none. */
export const faultsSchema = z.array(findingEntrySchema).max(FAULT_MAX_ENTRIES);

/** At most this many characters a verify close's `acceptance.output`
 * is stored whole (docs/plans/p6-n006-acceptance-check-on-a-node.md,
 * The refusals at two closes); over that, the first and last
 * `ACCEPTANCE_OUTPUT_KEEP_CHARS` are kept and the middle replaced by
 * one line counting what was dropped. */
export const ACCEPTANCE_OUTPUT_BOUND_CHARS = 8000;

/** How many characters are kept at each end of an over-bound
 * acceptance output. */
export const ACCEPTANCE_OUTPUT_KEEP_CHARS = 4000;

/** Over this many characters, a verify close's `acceptance.output` is
 * refused outright rather than bounded. */
export const ACCEPTANCE_OUTPUT_MAX_CHARS = 200000;

/** Over this many characters, a verify close's `report` — the review
 * round's full text (docs/specs/p6-n009-review-rules-in-the-service.md,
 * Criteria of child A3) — is refused outright, naming this cap. */
export const REPORT_MAX_CHARS = 60000;

/** A verify close's acceptance record (docs/plans/
 * p6-n006-acceptance-check-on-a-node.md, The refusals at two closes):
 * `command`, what the reviewer ran, checked character-identical to
 * the node's `acceptanceCheck.command`; `exitCode`, recorded and read
 * by nothing; `output`, standard output and standard error in the
 * order they arrived, at least one character, bounded at close. */
export const acceptanceRecordSchema = z.object({
  command: z.string().min(1),
  exitCode: z.number().int(),
  output: z.string().min(1),
});
export type AcceptanceRecord = z.infer<typeof acceptanceRecordSchema>;

/** At most this many entries a verify close's `toolRuns` carries
 * (P6-N007, child A3): one per effective `atVerify` tool dispatched
 * for the verified node's pull request. */
export const TOOL_RUN_RESULT_MAX_ENTRIES = 5;

/** Whether an `atVerify` tool run's per-test report was read, at a
 * `verify` close (docs/specs/p5-n128-test-result-on-a-criterion.md,
 * What the close records): `read`, with the count of tests the report
 * carried; `unread`, with the reason (RU-013); `none`, when no report
 * was sought — the run had no verdict at this close, or the verified
 * node's criteria name no test at all, so no artifact call was made. */
export const TOOL_RUN_REPORT_KINDS = ["read", "unread", "none"] as const;
export const toolRunReportSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("read"),
    count: z.number().int().nonnegative(),
  }),
  z.object({
    kind: z.literal("unread"),
    reason: z.string().min(1),
  }),
  z.object({ kind: z.literal("none") }),
]);
export type ToolRunReport = z.infer<typeof toolRunReportSchema>;

/** One `atVerify` tool's result, read at a `verify` close (P6-N007,
 * child A3, criteria 4 and 5): `workflow`, the file name; `verdict`,
 * `passed` or `failed` from a completed run, or `unread` when no
 * verdict was found by the close (never `none`, which is A4's own,
 * P6-N059); `runUrl` and `conclusion` on a completed run only; `error`
 * when the tool could not be started or read, naming what was
 * required and what was found (RU-013). `report` (docs/specs/
 * p5-n128-test-result-on-a-criterion.md, What the close records):
 * absent on a task closed before this field existed, present on every
 * entry a `verify` close builds from here on — the report belongs to
 * the run, while the per-criterion results (`testResults`) belong to
 * the criteria. */
export const toolRunResultSchema = z.object({
  workflow: z.string().min(1),
  pullRequest: z.string().regex(PULL_REQUEST, "owner/repo#number").optional(),
  verdict: z.enum(TOOL_RUN_VERDICTS),
  runUrl: z.string().min(1).optional(),
  conclusion: z.string().min(1).optional(),
  error: z.string().min(1).optional(),
  report: toolRunReportSchema.optional(),
});
export type ToolRunResult = z.infer<typeof toolRunResultSchema>;

/** A criterion's test result (docs/specs/
 * p5-n128-test-result-on-a-criterion.md, What the close records):
 * `passed`, `failed` or `skipped` from the report; `not-found` when no
 * read report carried the named test. */
export const TEST_RESULTS = [
  "passed",
  "failed",
  "skipped",
  "not-found",
] as const;
export type TestResult = (typeof TEST_RESULTS)[number];

/** One entry of a verify close's `testResults` (docs/specs/
 * p5-n128-test-result-on-a-criterion.md, What the close records):
 * `id`, a criterion id of the verified node; `test`, the name that
 * criterion named at the time, so a later edit of the criteria stays
 * visible; `result`; `ranAt` and `runUrl`, the answering run's own,
 * absent only on `not-found`. */
export const testResultEntrySchema = z
  .object({
    id: z.string().min(1).max(CRITERION_ID_MAX_CHARS),
    test: z.string().min(1).max(CRITERION_TEST_MAX_CHARS),
    result: z.enum(TEST_RESULTS),
    ranAt: timestamp.optional(),
    runUrl: z.string().min(1).optional(),
  })
  .superRefine((value, ctx) => {
    const shouldCarryTime = value.result !== "not-found";
    if (shouldCarryTime && value.ranAt === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["ranAt"],
        message: "ranAt is required unless result is not-found",
      });
    }
    if (!shouldCarryTime && value.ranAt !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["ranAt"],
        message: "ranAt is absent on a not-found result",
      });
    }
    if (shouldCarryTime && value.runUrl === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["runUrl"],
        message: "runUrl is required unless result is not-found",
      });
    }
    if (!shouldCarryTime && value.runUrl !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["runUrl"],
        message: "runUrl is absent on a not-found result",
      });
    }
  });
export type TestResultEntry = z.infer<typeof testResultEntrySchema>;

/** A verify close's `testResults` (docs/specs/
 * p5-n128-test-result-on-a-criterion.md, What the close records): at
 * most `CRITERIA_MAX_ENTRIES` entries, one per criterion of the
 * verified node at most. */
export const testResultsSchema = z
  .array(testResultEntrySchema)
  .max(CRITERIA_MAX_ENTRIES);

export const decisionSchema = z.object({
  id: decisionId,
  /** The node the decision belongs to, or null for a project decision. */
  node: nodeId.nullable(),
  question: z.string().min(1),
  /** A plain sentence of what is being asked, for the node panel's
   * open-decisions list (P5-N051, criterion 1): without one, the
   * panel shows the question's own first sentence, cut at the same
   * bound. Written only by `decision_open`; absent on a decision
   * opened before this field existed. */
  summary: z.string().min(1).max(DECISION_SUMMARY_MAX_CHARS).optional(),
  /** When the decision was opened (P5-N101, child 4, "Decision wait"):
   * `.optional()` with no default, written only by `decision_open`, so
   * a decision opened before this field existed reads as absent
   * (RU-019 answers that gap at the measure, not here). */
  opened: timestamp.optional(),
  options: z.array(z.string().min(1)),
  default: z.string().min(1).nullable(),
  chosen: z.string().min(1).nullable(),
  decided: date.nullable(),
  rationale: z.string().min(1).nullable(),
  /** Who closed the decision: `"view"` for a close made in the view,
   * or the closing session's string. Null on an open decision; absent
   * on a decision closed before this field existed. Written only by
   * `decision_close` (P5-N008). */
  answeredBy: z.string().min(1).nullable().optional(),
  /** The owner's words, verbatim, when a session closed the decision
   * on `ownerInstruction`. Null otherwise; absent on a decision closed
   * before this field existed. Written only by `decision_close`
   * (P5-N008). */
  ownerWords: z.string().min(1).nullable().optional(),
  /** A precedent: it decides the same question again without asking. */
  standing: z.boolean(),
  /** Where the full text is: a document and a location in it. */
  source: z.string().min(1).nullable(),
  /** The closed decision this one supersedes, named at `decision_open`
   * (P2-N129). Null, or absent on a decision closed before this field
   * existed. */
  replaces: decisionId.nullable().optional(),
  /** Set on the replaced decision when the decision naming it in
   * `replaces` closes (P2-N129): it no longer governs, and this names
   * the one that does. Null, or absent before this field existed. */
  replacedBy: decisionId.nullable().optional(),
  /** The standing decision this close rested on, cited in place of a
   * task or `ownerInstruction` (`approvedBy`, P2-N300): null, or
   * absent on a decision closed before this field existed. Written
   * only by `decision_close`, and never after — a closed decision is
   * never edited. */
  approvedBy: decisionId.nullable().optional(),
  /** A parked decision (docs/process/runs.md) is kept in the plan but
   * stops no step (P6-N010, F1): absent or false means gating, the
   * ordinary kind. Written only when true, by `decision_open` or an
   * ask of `task_close`; never set on an already-closed decision or
   * changed at `decision_close`. `.optional()` with no default (F5). */
  parked: z.boolean().optional(),
});
export type Decision = z.infer<typeof decisionSchema>;

/** Why a pattern is refused (the specification, The syntax the schema
 * admits): no leading `/`, no `\`, no `..` segment, non-empty, none of
 * `{ } ( ) [ ]`, and no `!` after the first character. Exported so the
 * matcher and the admission rule read the same rule the schema
 * enforces. */
export function fencePatternProblem(pattern: string): string | null {
  if (pattern.length === 0) return "a pattern must not be empty";
  if (pattern.startsWith("/")) return "a pattern must not have a leading /";
  if (pattern.includes("\\")) return "a pattern must not contain \\";
  for (let i = 0; i < pattern.length; i += 1) {
    const c = pattern[i]!;
    if ("{}()[]".includes(c)) {
      return `a pattern must not contain ${c}`;
    }
    if (c === "!" && i !== 0) {
      return "a pattern must not carry ! after the first character";
    }
  }
  if (pattern.split("/").includes("..")) {
    return "a pattern must not contain a .. segment";
  }
  return null;
}

const fencePattern = z.string().superRefine((value, ctx) => {
  const problem = fencePatternProblem(value);
  if (problem !== null) ctx.addIssue({ code: "custom", message: problem });
});

/** A root fence's `patterns` is refused when every entry excludes
 * (starts with `!`): it would include nothing (the specification,
 * Inside the fence). */
function notAllExcluding(patterns: string[], ctx: z.RefinementCtx): void {
  if (patterns.length > 0 && patterns.every((p) => p.startsWith("!"))) {
    ctx.addIssue({
      code: "custom",
      message:
        "a fence of only excluding patterns is refused: it includes nothing",
    });
  }
}

const fenceRolesField = z.array(z.enum(FENCE_ROLES)).min(1).optional();

/** A root fence: approved patterns, no parent (the specification,
 * Named fences: the registry). `.strict()` so a record carrying a
 * derived fence's own fields (`select`, `exclude`) fails this branch
 * of the union instead of silently stripping them — part of what
 * makes a record that is both kinds refused (invariant: never both). */
export const rootFenceSchema = z
  .object({
    patterns: z
      .array(fencePattern)
      .min(1)
      .max(100)
      .superRefine(notAllExcluding),
    derivesFrom: z.null(),
    roles: fenceRolesField,
    note: z.string().min(1).nullable().optional(),
  })
  .strict();

/** A derived fence: narrower than `derivesFrom` by construction,
 * needing no approval (the specification, Named fences: the registry).
 * `.strict()` so a record carrying a root fence's own `patterns`
 * fails this branch instead of silently stripping it. */
export const derivedFenceSchema = z
  .object({
    derivesFrom: fenceName,
    select: z.array(fencePattern).max(100).optional(),
    exclude: z.array(fencePattern).max(100).optional(),
    roles: fenceRolesField,
    note: z.string().min(1).nullable().optional(),
  })
  .strict();

/** A fence record is one of the two kinds above, never both (a
 * non-null `derivesFrom` with `patterns`) and never neither (missing
 * both `patterns` and a non-null `derivesFrom`). */
export const fenceSchema = z.union([rootFenceSchema, derivedFenceSchema]);
export type RootFence = z.infer<typeof rootFenceSchema>;
export type DerivedFence = z.infer<typeof derivedFenceSchema>;
export type Fence = z.infer<typeof fenceSchema>;

/** A text `highlights_set` accepts, at most this many characters
 * (P5-N052, criterion 1). */
export const HIGHLIGHTS_MAX_CHARS = 1200;

/** The project's most recent "how is the project progressing" account
 * (P5-N052): written by a session, stored and shown by the view, never
 * parsed. `sha` is the commit the plan's own content (nodes, tasks,
 * decisions) stood at when this was written — `highlights_set` changes
 * nothing else, so that commit's content is this account's baseline —
 * read back by the triager to tell whether the plan has changed since
 * (`changedNodesSince`). */
export const highlightsSchema = z.object({
  text: z.string().min(1).max(HIGHLIGHTS_MAX_CHARS),
  at: timestamp,
  session: z.string().min(1),
  sha: z.string().min(1),
});
export type Highlights = z.infer<typeof highlightsSchema>;

/** A plan line's identifier, the `P<n>` namespace a node's own
 * identifier begins with (`node_add`'s `line` argument, `lineOf`). */
export const LINE_ID = /^P\d+$/;
const lineIdField = z.string().regex(LINE_ID, "a plan line, P<n>");

const lineNameField = z
  .string()
  .min(1)
  .max(80)
  .superRefine((value, ctx) => {
    if (wordCount(value) < 2) {
      ctx.addIssue({ code: "custom", message: "a name is at least two words" });
    }
  });

/** A plan line's name and purpose (P5-N099, "The field"), the owner's
 * own words above that line's roots in `docs/plan.md` and the view.
 * Written only by `line_set`; nothing removes a key. */
export const lineSchema = z
  .object({
    name: lineNameField,
    purpose: z.string().min(1).max(240),
  })
  .strict();
export type Line = z.infer<typeof lineSchema>;

/** The order the lines are shown in `docs/plan.md`'s rendering and
 * the view's node tree (P5-N099, the owner's further criterion): a
 * list of plan-line identifiers, no duplicate. Written only by
 * `line_order_set`, which names what made the order change before;
 * absent until the first call, so the lines keep today's
 * ascending-numeric default (criterion 8) until the owner asks
 * otherwise. A line this list omits sorts after every line it names,
 * in ascending numeric order among the omitted — a node being added,
 * finished or re-read never reorders this list itself. */
export const lineOrderField = z.array(lineIdField).superRefine((order, ctx) => {
  if (new Set(order).size !== order.length) {
    ctx.addIssue({ code: "custom", message: "lineOrder has a duplicate" });
  }
});
export type LineOrder = z.infer<typeof lineOrderField>;

/** At most this many characters in one improvement entry's `text`
 * (P5-N111, criterion 1). */
export const IMPROVEMENT_TEXT_MAX_CHARS = 240;

/** Where friction landed, exactly one of a node, a decision, a task,
 * a view page or a tool name (P5-N111, criterion 1), attached by
 * whatever writes the entry and never typed as a free field: the MCP
 * tool and the view route each fill exactly one. */
export const improvementPlaceSchema = z
  .object({
    node: nodeId.optional(),
    decision: decisionId.optional(),
    task: taskIdField.optional(),
    page: z.string().min(1).optional(),
    tool: z.string().min(1).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const set = (["node", "decision", "task", "page", "tool"] as const).filter(
      (k) => value[k] !== undefined,
    );
    if (set.length !== 1) {
      ctx.addIssue({
        code: "custom",
        message: "place is exactly one of node, decision, task, page or tool",
      });
    }
  });
export type ImprovementPlace = z.infer<typeof improvementPlaceSchema>;

/** Who wrote an improvement entry (P5-N111, criterion 1): the owner
 * through a view control, a session at its own `task_close`, or the
 * service's own code seeing one of its symptoms. */
export const IMPROVEMENT_SOURCES = ["owner", "session", "service"] as const;
export const improvementSourceSchema = z.enum(IMPROVEMENT_SOURCES);
export type ImprovementSource = (typeof IMPROVEMENT_SOURCES)[number];

/** A cause's own slug (P5-N101, child 5, criterion 8): the same shape
 * as `FENCE_NAME`, a different domain. */
export const IMPROVEMENT_CAUSE = /^[a-z0-9][a-z0-9-]{1,47}$/;
const improvementCauseField = z
  .string()
  .regex(IMPROVEMENT_CAUSE, "a cause slug, lowercase and hyphenated");

/** At most this many characters in a cause's one-line reason
 * (P5-N101, child 5, criterion 8), the same bound `faults` gives one
 * line. */
export const IMPROVEMENT_CAUSE_REASON_MAX_CHARS = 200;

/** A flow's own id, the record's key (P5-N101, child 7, criterion
 * 14): the same shape as `FENCE_NAME` and a cause slug, a different
 * domain. Written only by `flow_set`. Declared ahead of
 * `improvementEntrySchema`, which cites it for `flow`. */
export const FLOW_ID = /^[a-z0-9][a-z0-9-]{1,47}$/;
export const flowIdField = z
  .string()
  .regex(FLOW_ID, "a flow id, lowercase and hyphenated");

/** Whether an entry is about the orchestrator itself rather than the
 * hosted project's own product (P5-N101, child 10, criterion 16):
 * absent reads as the project's own, so no entry written before this
 * field existed is re-routed. The only value today — every other case
 * is "a hosted project's own product", which takes no value at all. */
export const IMPROVEMENT_ABOUT = ["orchestrator"] as const;
export const improvementAboutSchema = z.enum(IMPROVEMENT_ABOUT);
export type ImprovementAbout = (typeof IMPROVEMENT_ABOUT)[number];

/** Where a copied entry (criterion 16) came from: the project whose
 * own list first carried it, and that entry's own `id` there — never
 * this project's own `node`, `decision` or `task` ids, which belong to
 * a different project's namespace and would mislink if reused as this
 * entry's `place`. */
export const improvementFromSchema = z
  .object({
    project: z.string().regex(/^[\w.-]+\/[\w.-]+$/, "owner/name"),
    entry: z
      .string()
      .regex(/^IE-\d+$/, "an improvement entry identifier, IE-<n>"),
  })
  .strict();
export type ImprovementFrom = z.infer<typeof improvementFromSchema>;

/** One entry on the project's improvement list (P5-N111, criterion
 * 1): `id` minted by the service, upward from `IE-1`; `at`, the
 * service's clock; `source` and `by`, who saw the friction and wrote
 * it down; `place`, where it was seen; `text`, one line.
 * `cause` and `causeReason` (P5-N101, child 5, criteria 8 and 9):
 * written only by `improvement_group`, grouping this entry with every
 * other open one the triager read the same way; `node`, written the
 * same call, the one proposed node this cause's entries all name once
 * the cause repeats or one of them stopped a task. `about` and `from`
 * (P5-N101, child 10, criterion 16): `about` names what the entry
 * concerns; `from`, present only on a copy routed here from another
 * project, names where it came from. `flow` (P5-N101, child 7,
 * criterion 14): the flow this entry is a departure of, when it is
 * one — a departure the service cannot see for itself (a session's
 * reading, the owner's searching), recorded by hand and counted
 * against that flow's adherence. */
export const improvementEntrySchema = z
  .object({
    id: z.string().regex(/^IE-\d+$/, "an improvement entry identifier, IE-<n>"),
    at: timestamp,
    source: improvementSourceSchema,
    by: z.string().min(1),
    place: improvementPlaceSchema,
    text: z.string().min(1).max(IMPROVEMENT_TEXT_MAX_CHARS),
    cause: improvementCauseField.optional(),
    causeReason: z
      .string()
      .min(1)
      .max(IMPROVEMENT_CAUSE_REASON_MAX_CHARS)
      .optional(),
    node: nodeId.optional(),
    about: improvementAboutSchema.optional(),
    from: improvementFromSchema.optional(),
    flow: flowIdField.optional(),
  })
  .strict();
export type ImprovementEntry = z.infer<typeof improvementEntrySchema>;

/** At this many open entries the check warns, naming the count
 * (P5-N111, criterion 7; invariant 18): never an error, and no entry
 * is refused for want of room — a refused notice is a lost notice. */
export const IMPROVEMENT_WARN_AT = 200;

/** At most this many ordered steps a flow's record names (criterion
 * 14): a generous bound, never reached by any of D606's four. */
export const FLOW_STEPS_MAX = 20;

const flowStepNameField = z.string().min(1).max(80);

/** A flow's name, the owner's own words (criterion 14): the same
 * two-words rule `lineSchema`'s own `name` takes, so a flow reads as a
 * named process rather than a single word. */
const flowNameField = z
  .string()
  .min(1)
  .max(80)
  .superRefine((value, ctx) => {
    if (wordCount(value) < 2) {
      ctx.addIssue({ code: "custom", message: "a name is at least two words" });
    }
  });

/** A flow's three bounds (criterion 14): `maxSteps` and `maxMinutes`
 * are what the service checks a run against; `needsAtHand` is what
 * the actor must have without searching for it — the service cannot
 * see a session's reading or the owner's searching, so this is read
 * by a person, never checked by the service itself (the plan, "5.
 * Ideal flows, and confirming an improvement"). */
export const flowBoundsSchema = z
  .object({
    maxSteps: z.number().int().positive(),
    maxMinutes: z.number().int().positive(),
    needsAtHand: z.string().min(1).max(400),
  })
  .strict();
export type FlowBounds = z.infer<typeof flowBoundsSchema>;

/** One flow record, set by `flow_set` (P5-N101, child 7, criterion
 * 14): a name, the ordered steps, and the bounds. The steps are shown
 * to a person reading the flow; the service's own run detection (see
 * `src/model/flows.ts`) is fixed to the small set of flow ids it knows
 * how to read off the journal and the plan, named there — a flow id
 * outside that set is recorded but answers with a reason instead of a
 * figure, never guessed at from `steps`' own text. */
export const flowSchema = z
  .object({
    name: flowNameField,
    steps: z.array(flowStepNameField).min(1).max(FLOW_STEPS_MAX),
    bounds: flowBoundsSchema,
  })
  .strict();
export type Flow = z.infer<typeof flowSchema>;

export const stateSchema = z.object({
  schema: z.literal(SCHEMA_VERSION),
  /** The managed repository, `owner/name`. */
  project: z.string().regex(/^[\w.-]+\/[\w.-]+$/, "owner/name"),
  nodes: z.array(nodeSchema),
  tasks: z.array(taskSchema),
  decisions: z.array(decisionSchema),
  /** Named fences (P6-N005, Named fences: the registry): a key is a
   * name matching `FENCE_NAME`, a value a root or a derived fence.
   * Added only by `fence_add`; nothing removes a key. Absent until the
   * first one is added. */
  fences: z.record(fenceName, fenceSchema).optional(),
  /** The highest number ever used under each identifier prefix whose
   * holder was removed: `P2` for nodes of a plan line, `T` for tasks,
   * `D` for decisions. An identifier is never reused (invariant 1), so
   * the next one is above both this and every identifier in use.
   * Absent until something is removed. */
  highWater: z.record(z.string(), z.number().int().nonnegative()).optional(),
  /** The project's highlights panel (P5-N052). Absent until the first
   * `highlights_set`. */
  highlights: highlightsSchema.optional(),
  /** A name and a one-sentence purpose for each plan line (P5-N099),
   * shown above that line's roots by `docs/plan.md`'s rendering and
   * the view's node tree. A key is a plan line, `LINE_ID`. Written
   * only by `line_set`; nothing removes a key, so a line that loses
   * its last node to `node_remove` leaves a warning, not an error
   * (invariant 17). Absent until the first `line_set`, as `highlights`
   * is. */
  lines: z.record(lineIdField, lineSchema).optional(),
  /** The order the lines are shown in (P5-N099, the owner's further
   * criterion), written only by `line_order_set`. Absent until the
   * first call; see `lineOrderField`. */
  lineOrder: lineOrderField.optional(),
  /** The project's open improvement entries (P5-N111): friction not
   * yet reviewed, written by the owner, a session or the service
   * itself. Absent until the first `improvement_add`, as `highlights`
   * is. Holds open entries only; closing one is a later child's work. */
  improvements: z.array(improvementEntrySchema).optional(),
  /** A named, ideal process, each a name, ordered steps and bounds
   * (P5-N101, child 7, criterion 14): the service reports how the real
   * flow departs from it. A key is a flow id, `FLOW_ID`. Written only
   * by `flow_set`; nothing removes a key. Absent until the first call,
   * as `highlights` is. */
  flows: z.record(flowIdField, flowSchema).optional(),
});
export type State = z.infer<typeof stateSchema>;

export function wordCount(text: string): number {
  return text
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0).length;
}

/** What a zod type says about itself (zod 4's `def`), to the extent
 * field order needs: the kind, and the types it holds. */
interface SchemaDef {
  type: string;
  shape?: Record<string, z.ZodType>;
  element?: z.ZodType;
  valueType?: z.ZodType;
  innerType?: z.ZodType;
  options?: z.ZodType[];
}

function defOf(schema: z.ZodType): SchemaDef {
  return schema.def as SchemaDef;
}

/** The definition under the wrappers that hold their subject in
 * `innerType` — `optional`, `nullable`, `default` and the rest — so
 * that ordering reaches the object, array or record beneath. */
function innermost(schema: z.ZodType): SchemaDef {
  let def = defOf(schema);
  while (def.innerType !== undefined) def = defOf(def.innerType);
  return def;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A copy of `value` whose every object holds its fields in the order
 * `schema` declares them, at every level (P4-N057). This is the one
 * place field order is decided, so no part of the service keeps a list
 * of the schema's field names by hand: a field added to a schema here
 * takes its place in the file by that alone.
 *
 * The schema is read, never applied. A value that does not satisfy it
 * is ordered as far as the shapes reach and copied through otherwise,
 * so serialising never throws on what the importer builds or a broken
 * file carries; a field the schema does not declare keeps its own
 * place after the declared ones, so nothing is dropped. Validation is
 * `checkState`'s job, and the store refuses a write that fails it.
 */
function orderBySchema(schema: z.ZodType, value: unknown): unknown {
  const def = innermost(schema);
  if (def.type === "union") {
    const option = def.options?.find((o) => o.safeParse(value).success);
    return option === undefined ? value : orderBySchema(option, value);
  }
  if (def.type === "array" && Array.isArray(value)) {
    const element = def.element;
    return element === undefined
      ? value
      : value.map((item) => orderBySchema(element, item));
  }
  if (!isObject(value)) return value;
  if (def.type === "record") {
    const valueType = def.valueType;
    if (valueType === undefined) return value;
    // A record's own keys are data, not fields: they keep their order.
    return Object.fromEntries(
      Object.entries(value).map(([key, v]) => [
        key,
        orderBySchema(valueType, v),
      ]),
    );
  }
  const shape = def.type === "object" ? def.shape : undefined;
  if (shape === undefined) return value;
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(shape))
    if (Object.hasOwn(value, key)) out[key] = orderBySchema(field, value[key]);
  for (const [key, v] of Object.entries(value))
    if (!Object.hasOwn(shape, key)) out[key] = v;
  return out;
}

/** Serialises a state the one way `check` and `render` expect: every
 * object's fields in the order its schema declares them. */
export function formatState(state: State): string {
  return JSON.stringify(orderBySchema(stateSchema, state), null, 2) + "\n";
}
