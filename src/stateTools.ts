/**
 * The MCP tools over the state file (the rebuild plan, milestone 3):
 * `plan_read`, `node_update`, `task_open`, `task_close`,
 * `decision_open` and `decision_close`. Each write goes through the
 * store (src/model/store.ts): checked, rendered, one commit on the
 * default branch, one journal event. A write the invariants refuse
 * comes back as a tool error naming them; nothing is committed.
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import {
  NODE_CLASS_LABELS,
  childrenOf,
  classifyAll,
  resolveFencePure,
  type Finding,
} from "./model/check.js";
import { originsOfDecisions } from "./model/decisionOrigins.js";
import {
  addFence,
  insideFence,
  matchesFencePattern,
  resolveFence,
} from "./model/fences.js";
import { setLine, setLineOrder } from "./model/lines.js";
import { buildAllFlowFigures, setFlow } from "./model/flows.js";
import {
  COST_SOURCES,
  DECISION_SUMMARY_MAX_CHARS,
  FAULT_MAX_ENTRIES,
  FENCE_NAME,
  FENCE_ROLES,
  FINDING_TEXT_MAX_CHARS,
  FLOW_STEPS_MAX,
  HIGHLIGHTS_MAX_CHARS,
  IMPROVEMENT_CAUSE,
  IMPROVEMENT_CAUSE_REASON_MAX_CHARS,
  IMPROVEMENT_SOURCES,
  IMPROVEMENT_TEXT_MAX_CHARS,
  LINE_ID,
  REPORT_MAX_CHARS,
  STAGES,
  STEPS,
  TASK_PROGRESS_NOTE_MAX_CHARS,
  TASK_STATUSES,
  TAKEN_VALUES,
  acceptanceRecordSchema,
  faultsSchema,
  flowBoundsSchema,
  flowIdField,
  holdSchema,
  improvementAboutSchema,
  improvementPlaceSchema,
  levelInputSchema,
  lineOrderField,
  lineSchema,
  nodeSchema,
  showcaseSchema,
  findingsSchema,
  verdictsSchema,
  type AcceptanceCheck,
  type Criterion,
  type Decision,
  type Node,
  type State,
  type TestResultEntry,
  type ToolRunReport,
  type ToolRunResult,
} from "./model/schema.js";
import {
  addImprovementEntry,
  addNode,
  ancestorsOf,
  candidates,
  closeImprovementEntry,
  closeStale,
  closeTask,
  completeNode,
  describeUnavailable,
  effectiveMergeRule,
  effectiveTools,
  parseToolsSettings,
  expectedHeads,
  failedCheckNode,
  isHigherReview,
  mergesAtClose,
  mergeSetOf,
  nextDecisionId,
  nextTaskId,
  notOpenTaskMessage,
  offerOn,
  openParkedDecisions,
  openTask,
  parseMergeRuleSetting,
  pullRequestsOf,
  FULL_SHA,
  recordCost,
  removeNode,
  repositoryForStep,
  repositoryOf,
  roundsToContinue,
  scopeOf,
  setHighlights,
  staleTasks,
  STEP_ROLES,
  taskToSupersede,
  type Candidate,
  supersededPullRequestsOf,
  type CloseInput,
  type CloseResult,
  type MergeRule,
  type OpenResult,
  type RemoveResult,
  type ToolsSettings,
} from "./model/loop.js";
import {
  allTasks,
  buildEnvelope,
  type EnvelopeTask,
} from "./model/claimEnvelope.js";
import { migrateCriteriaFromNotes } from "./model/criteriaMigration.js";
import {
  blindRead,
  classifyDecisions,
  classifyDecisionsOfNode,
  verificationWindow,
  withholdDecisionRecord,
  withholdExecuteTaskAccount,
  type DecisionWithholding,
} from "./model/workerAccount.js";
import { closeDecision, updateNode } from "./model/mutations.js";
import {
  checkApprovedByClose,
  parseStandingCloses,
} from "./model/standingCloses.js";
import {
  NotFoundError,
  ResetStateInvalidError,
  StateStore,
  StateUnreadableError,
  WriteAttemptsExhaustedError,
  WriteRefusedError,
  type WriteEvent,
  type WriteResult,
} from "./model/store.js";
import { GithubAppAuthError } from "./planRegister/githubAppAuth.js";
import {
  GithubAppNotConfiguredError,
  getDefaultCommitReader,
  getDefaultGitWriter,
  getDefaultPreviewDispatch,
  getDefaultPullRequestDetails,
  getDefaultPullRequests,
  getDefaultShowcaseFiles,
  getDefaultToolRun,
} from "./planRegister/defaultFetcher.js";
import type {
  ToolDispatch,
  ToolRunReader,
} from "./planRegister/toolRunClient.js";
import {
  ensureToolRun,
  readToolRunStatus,
  type ToolCheckOutcome,
} from "./toolRun/run.js";
import { toolRunIdentifier } from "./toolRun/ledger.js";
import {
  readToolReport,
  runIdFromUrl,
  type ToolReport,
  type ToolReportReader,
  type ToolReportResult,
} from "./toolRun/report.js";
import { dispatchAfterMergeTools } from "./toolRun/afterMergeDispatch.js";
import {
  getDefaultHeartbeatRecordStore,
  getDefaultVersionMarker,
} from "./marker/default.js";
import { getDefaultHeldStateWriter } from "./heldState/default.js";
import { readHeldStateMode } from "./heldState/settings.js";
import { GithubRateLimitExceededError } from "./planRegister/githubRateLimit.js";
import {
  ShowcaseFileFetchError,
  ShowcaseFileNotFoundError,
  type ShowcaseFileReader,
} from "./planRegister/showcaseFiles.js";
import { GitConflictError, GitWriteError } from "./planRegister/gitWriter.js";
import { HeldStatePendingError } from "./heldState/heldStateStore.js";
import {
  NotMergeableError,
  parsePullRequestRef,
  PullRequestError,
  appendMergeRefusalLine,
  ensureMerged,
  mergeRefusalRawText,
  parseMergeRefusedLines,
  type ChangedFile,
  type PullRequests,
  type PullRequestState,
} from "./planRegister/pullRequests.js";
import type {
  PullRequestDetails,
  PullRequestDetailsAnswer,
} from "./planRegister/pullRequestDetails.js";
import {
  PreviewDispatchError,
  type PreviewDispatch,
} from "./planRegister/previewDispatch.js";
import {
  findPreviewDeploy,
  loadPreviewDeploys,
  type PreviewDeploy,
} from "./previewDeploys.js";
import {
  isResettableProject,
  loadResettableProjects,
} from "./resettableProjects.js";
import {
  boundReading,
  readPreview,
  type PreviewReadRuntime,
} from "./previewReading.js";
import { ANSWER_BUDGETS } from "./model/answerBudgets.js";
import { GithubFetchError } from "./planRegister/registerFetcher.js";
import { readSettingsText } from "./settingsFile.js";
import { requirePendingDocs } from "./pendingDocs.js";
import { appendMergeRuleFinishedLine } from "./mergeRuleJournal.js";
import { defaultFireRuntime } from "./fire/default.js";
import { parseMeasureSettings } from "./measure/settings.js";
import { parseImproveSettings } from "./improve/settings.js";
import {
  acceptedAndDoneSinceReviewBefore,
  REVIEW_NODE_TITLE,
  reviewBefore,
  reviewDue,
  reviewNodeInput,
} from "./model/improvementReview.js";
import { parseProjectId, projectId } from "./projects.js";
import {
  groupImprovementEntries,
  type ImprovementGroupResult,
} from "./model/improvementGroup.js";
import {
  DEFAULT_REVIEW_SETTINGS,
  WITHHELD,
  parseReviewSettings,
  type ReviewSettings,
} from "./review/settings.js";
import { cutDocument, cutPatch } from "./review/cut.js";
import { getFireToken } from "./fire/secrets.js";
import {
  activePreviewReservation,
  lastStateWriteTimestampsByTask,
  matchFiredFor,
  parseJournal,
  parseTaskOpens,
  previewReleasedLine,
  previewReservedLine,
  sessionBody,
  type FiredSessionLine,
  type PreviewReleasedLine,
  type PreviewReservedLine,
} from "./fire/ledger.js";
import { parseTaskLivenessSettings } from "./model/taskLiveness.js";
import {
  taskDeadline,
  TASK_TIME_LIMIT_HOURS,
  type Deadline,
} from "./model/taskDeadline.js";
import { buildRunMeasures } from "./model/runMeasures.js";
import { reduceRunMeasures } from "./model/runFiguresBudget.js";
import {
  appendCloseRefusedLine,
  parseCloseRefusedLines,
  parseStepOfferedLines,
} from "./model/measuresLedger.js";
import { buildProjectMeasuresOverWindows } from "./model/projectMeasures.js";
import { VIEW_SESSION } from "./view/parts.js";
import { appendMergeWatchLines, type FireRuntime } from "./fire/run.js";
import { RUN_JOURNAL_MONTHS } from "./fire/budgetRun.js";
import { defaultWatchRuntime } from "./watch/default.js";
import {
  registeredMailboxes,
  registeredMailboxFor,
  parseWatchJournal,
} from "./watch/ledger.js";
import { type WatchRuntime } from "./watch/run.js";
import { parseRunJournal } from "./model/runLedger.js";
import { budgetStatus, nodeAndDescendants } from "./model/run.js";
import { defaultTriagerRuntime } from "./triager/default.js";
import { mayCloseAuthorizedAnswer } from "./triager/decide.js";
import { parseTriagerSettings } from "./triager/settings.js";
import { type TriagerRuntime } from "./triager/run.js";
import { CHECK_TIME_MARGIN_MS } from "./model/checkBudget.js";
import { checksDeferredLine } from "./model/deferredChecks.js";
import {
  createPostCommitChecks,
  makeCheckPullRequestWatches,
} from "./model/postCommitChecks.js";
import { getDefaultChecksQueue } from "./checks/default.js";
import type { ChecksQueueSender } from "./checks/queue.js";
import { getDefaultHeartbeatQueue } from "./fire/heartbeatDefault.js";
import type { HeartbeatQueueSender } from "./fire/heartbeatQueue.js";
import type { HeartbeatRecordStore } from "./marker/s3Heartbeat.js";
import { maybeSeedHeartbeat } from "./fire/heartbeatSeed.js";
import {
  hashArgs,
  idempotentResultLine,
  latestIdempotentResultLine,
  parseIdempotentResults,
} from "./model/idempotency.js";
import { logWriteStep, recordServiceError } from "./model/writeLog.js";

/** What every enlisted session is told when it connects: the loop's
 * protocol, since nothing else reaches a session that was simply
 * asked to work on a node (owner, 2026-11-11). */
export const SERVER_INSTRUCTIONS = [
  "This service holds the plan of the project as one checked file, orchestration/state.json, and is the only writer of it, of docs/plan.md, of docs/plan-register.md, of docs/backlog.md and of the journal (orchestration/journal/YYYY-MM.jsonl, one file per calendar month). Never edit those files by hand; every change goes through these tools, one commit each.",
  "Work on a plan node goes through a task, whoever asked for it:",
  "1. `task_next` (with your role: planner, implementer or reviewer) answers the next node that offers a step, or call `plan_read` with a node to see one you were pointed at. Pass the repository you are working in, and it answers only that repository's steps.",
  "2. `task_open` claims the node for a step before you start. It answers the node, its documents, the decisions on it and above it, and the standing decisions, which bind every task. If it refuses, the reason is the answer: tell the person and stop.",
  "3. Do the work on a branch and open a pull request. Do not merge it: the service merges it when the result is accepted. Commit to it only while your task is open: the service refuses to merge a pull request that has commits made after its last execute task closed.",
  "4. `task_close` records the result: status, a summary of at most sixty words, the pull request (or the branch, and the service opens one), and questions for the owner as `asks`. A plan or specify step delivers the node's outcome and documents here.",
  "   - `closed`: the step is finished and its criteria are met. Never close `closed` with a criterion unmet.",
  "   - `needs-judgment`, with `asks`: the work cannot finish until the owner answers. The questions gate the node; once they are answered the node offers the same step again, and the new task opens a pull request of its own from the head the claim names.",
  "   - `blocked`: something outside the session stops the work, and the node is held for the owner. With `asks`, the questions gate it instead.",
  "   - A reviewer closes a failed verification as `blocked`, with each unmet criterion in the summary. That is not a stop for the owner: the node offers `execute` again for the rework, the rework's task is told what failed, and its close sends the node back for verification. An `execute` step offered again after a `needs-judgment`, `blocked` or `stale` close takes the same rule: the claim's `rework` answer names the pull request to continue on and the head to branch from, and the service supersedes that pull request at the next close that records one.",
  "5. When the answer carries `stop`, or `task_next` answers nothing, return to the person: the owner answers decisions and lifts holds in the view.",
  "Every write to a node or a decision (`node_update`, `node_add`, `node_remove`, `decision_open`, `decision_close`) names the open task it is part of as `task`, and is refused without one. The only exception is a change the owner dictated to you in this conversation: pass their words as `ownerInstruction`. Being asked to work on a node is not that: claim it.",
  "A node that turns out to be obsolete is removed with `node_remove`, not parked or held; git keeps its history. A hold or a park is for work that will resume.",
  "To move a document a node links: under your open execute task, call `node_update` on that node with `docsOnMerge` naming the new path, then move the file in your task's pull request. The old path is cleared at once and the new one is set when your node is done. Never move a linked file without it: the state file would name a path that is gone.",
  "A node's `repository`, the repository its work is claimed from, is set or cleared with `node_update`, under an open task or the owner's words; a child's defaults to its parent's at `node_add`, unless that write names its own repository, for a child whose work is in another repository than its parent's. Changing it during another session's open task counts as a changed scope, like the title, outcome, parent, dependencies or documents.",
  "Do not estimate token counts at `task_close`: the repository's hook measures a task's cost and records it with `task_cost`.",
  "Pass `session` on every write: your session's own name or identifier, so the journal says who wrote.",
  "Every write answers once it commits, never held for the checks that follow it; pass `idempotencyKey` on a write whose answer you may not receive, and a resend naming the same tool and key within ten minutes answers the first call's own result again, committing nothing.",
].join("\n");

export interface StateToolsOptions {
  /** Test-only: the store over a fake repository. Production builds
   * one over the GitHub App. */
  store?: StateStore;
  /** Test-only: the store an entry `about: "orchestrator"` is copied
   * into (P5-N101, child 10, criterion 16), keyed by the target
   * project `improve.orchestratorProject` names. Production builds
   * one over the GitHub App the same way `defaultStoreForProject`
   * already does for the service's own symptoms. */
  otherProjectStore?: (project: { owner: string; repo: string }) => StateStore;
  /** Test-only: the pull request client. Production uses the App. */
  pullRequests?: PullRequests;
  /** Test-only: the pull request detail reader (P2-N087), for a
   * `verify` step's claim. Production uses the App. */
  pullRequestDetails?: PullRequestDetails;
  /** Test-only: the preview-run dispatcher (P2-N074), for a `verify`
   * step's claim on a node with a preview configured. Production uses
   * the App. */
  previewDispatch?: PreviewDispatch;
  /** Test-only: the tool-run client (P6-N007, child A2) — dispatches a
   * node's custom tool and reads its verdict. Production uses the
   * App, the same `Actions: Read and write` permission the preview
   * dispatcher already needs. */
  toolRun?: ToolDispatch & ToolRunReader & ToolReportReader;
  /** Test-only: the preview reading's runtime (P2-N127) — the token
   * read and the clock `preview_read` and a verify claim's own
   * reading use. Production reads the token from Secrets Manager
   * through `getFireToken`, which already caches it. */
  previewRead?: PreviewReadRuntime;
  /** Test-only: the showcase file reader (P5-N056), for `task_close`'s
   * check that a showcase path is in the pull request's tree at its
   * head. Production uses the App. */
  showcaseFiles?: ShowcaseFileReader;
  now?: () => Date;
  /** The project this server's endpoint path resolved to (P2-N054,
   * design 1, S2): required in production, where `store` and
   * `pullRequests` are built from it; a test that supplies both
   * directly need not pass it. */
  project?: { owner: string; repo: string };
  /** Test-only: the fire check's runtime (P2-N048). Production builds
   * one over AWS Secrets Manager and the real endpoint, from
   * `project`; with no `project` either, the fire check is skipped —
   * every existing test that supplies its own `store` with no
   * `project` keeps running with firing off, not failing. */
  fire?: FireRuntime;
  /** Test-only: the watch check's runtime (P5-N043). Production
   * builds one from `project`, the same way `fire` does. */
  watch?: WatchRuntime;
  /** Test-only: the triager check's runtime (P5-N044). Production
   * builds one from `project`, the same way `fire` and `watch` do. */
  triager?: TriagerRuntime;
  /** The caller's own remaining time (P2-N171, criterion 1): production
   * wraps the Lambda context's `getRemainingTimeInMillis` (src/httpApp.ts);
   * a test that gives its own answers the budget it wants to force.
   * Absent — every existing test, and any run outside Lambda — means
   * no deadline: the post-commit checks run exactly as they always
   * have, in full, before the write answers. */
  getRemainingTimeMs?: () => number;
  /** Test-only: the checks queue's send side (node P2-N276, criterion
   * 2). Production reads `CHECKS_QUEUE_URL`; absent — every test that
   * gives neither this nor that variable — a committed write takes the
   * in-request fallback (criterion 8), exactly as every check ran
   * before this node. */
  checksQueue?: ChecksQueueSender;
  /** Test-only: the heartbeat's queue send side (node P2-N293).
   * Production reads `CHECKS_QUEUE_URL`, the same queue `checksQueue`
   * reads. Absent — every test that gives neither this nor that
   * variable — a write seeds no heartbeat, the same "unconfigured is
   * not an error" reading `checksQueue` gives the checks queue. */
  heartbeatQueue?: HeartbeatQueueSender;
  /** Test-only: the heartbeat's own tick record (node P2-N293).
   * Production reads `STATE_BUCKET_NAME`. Absent, a write seeds no
   * heartbeat either, the same reading `heartbeatQueue` gives. */
  heartbeatStore?: HeartbeatRecordStore;
}

type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

function ok(structuredContent: Record<string, unknown>): ToolResult {
  return {
    content: [
      { type: "text", text: JSON.stringify(structuredContent, null, 2) },
    ],
    structuredContent,
  };
}

function toolError(text: string): ToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

function findingText(f: Finding): string {
  return `${f.severity} ${f.invariant}${f.subject ? ` ${f.subject}` : ""}: ${f.message}`;
}

function findingsText(findings: Finding[]): string {
  return findings.map(findingText).join("\n");
}

export function describeError(err: unknown): string {
  if (err instanceof WriteRefusedError) {
    const committed =
      err.merged.length > 0
        ? `nothing from this write was committed, though ${err.merged.join(", ")} ${err.merged.length === 1 ? "was" : "were"} merged before the refusal`
        : "nothing was committed";
    return `refused: the change would violate the state's invariants; ${committed}.\n${findingsText(err.findings)}`;
  }
  if (err instanceof StateUnreadableError) {
    return `${err.message}; fix the file by hand before any tool can write.\n${findingsText(err.findings)}`;
  }
  if (err instanceof ResetStateInvalidError) {
    return `refused: ${err.message}; nothing was committed.\n${findingsText(err.findings)}`;
  }
  if (err instanceof NotFoundError) return err.message;
  if (err instanceof HeldStatePendingError) return err.message;
  if (err instanceof WriteAttemptsExhaustedError) {
    return `refused: ${err.message}`;
  }
  if (err instanceof GitConflictError) {
    return `${err.message}; the write was retried and the branch kept moving. Read and try again.`;
  }
  if (err instanceof GithubAppNotConfiguredError) return err.message;
  if (err instanceof GithubRateLimitExceededError) return err.message;
  if (err instanceof NotMergeableError) {
    return `${err.message}. ${mergeRefusalRawText(err)} Nothing was committed; a node is done only when its pull requests are merged.`;
  }
  if (
    err instanceof PullRequestError ||
    err instanceof GithubAppAuthError ||
    err instanceof GithubFetchError ||
    err instanceof GitWriteError ||
    err instanceof PreviewDispatchError ||
    err instanceof ShowcaseFileFetchError
  ) {
    return `${err.message} (HTTP ${err.status}): ${err.body}`;
  }
  if (err instanceof Error) return err.message;
  return String(err);
}

/** How a session's write to a node or a decision is authorized (owner,
 * 2026-11-12): by the open task it is part of, or, for a change the
 * owner dictated, by the owner's words. */
const authorityFields = {
  task: z
    .string()
    .regex(/^T\d{3,}$/)
    .optional()
    .describe(
      "The open task this write is part of: claim the node with task_open first. Required unless ownerInstruction is given.",
    ),
  ownerInstruction: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Only when the owner dictated this exact change to you in this conversation (hold, park, remove, retitle, answer a decision): their words, quoted. Never a way to do a node's work without a task.",
    ),
};

interface Authority {
  task?: string | undefined;
  ownerInstruction?: string | undefined;
  /** `decision_close` only (P5-N044, specification criterion 13):
   * true when the caller's own `chosen` is the one answer
   * `triager.mayClose` and a fresh server-side check both authorize
   * for this decision, with neither `task` nor `ownerInstruction`
   * given — the tool handler refuses the two together before this is
   * ever set, so `authorize` need not repeat that check. */
  mayCloseVerified?: boolean;
  /** `decision_close` only (P2-N300, specification criterion 1): the
   * identifier of a closed, standing, citable decision, already
   * checked fresh by the tool handler (`checkApprovedByClose`) along
   * with the one-authority exclusivity `authorize` need not repeat —
   * so, as with `mayCloseVerified`, this is trusted at face value. */
  approvedBy?: string | undefined;
}

/** The task a write is under, the owner's instruction it rests on, or
 * (`decision_close` only) a fresh `triager.mayClose` verification or a
 * cited standing decision (`approvedBy`); a write with none of the
 * four is refused. */
function authorize(
  state: State,
  input: Authority,
): { task: string | null; note: string } {
  if (input.task !== undefined) {
    const task = state.tasks.find((t) => t.id === input.task);
    if (!task) throw new NotFoundError(`no task ${input.task}`);
    if (task.status !== "open") {
      throw new NotFoundError(notOpenTaskMessage(task));
    }
    return { task: task.id, note: "" };
  }
  const words = input.ownerInstruction?.trim() ?? "";
  if (words !== "") {
    return {
      task: null,
      note: ` [no task; the owner's instruction: ${JSON.stringify(words)}]`,
    };
  }
  if (input.mayCloseVerified) {
    return {
      task: null,
      note: " [no task; the triager's mayClose (D334), verified fresh]",
    };
  }
  if (input.approvedBy !== undefined) {
    return {
      task: null,
      note: ` [no task; approvedBy ${input.approvedBy}]`,
    };
  }
  throw new NotFoundError(
    "refused: this write is not under a task. Claim the node with task_open and pass the task's identifier as `task`. " +
      "Only for a change the owner dictated to you in this conversation, pass their words as `ownerInstruction` instead. Nothing was committed.",
  );
}

const nodeId = z
  .string()
  .regex(/^P\d+-N\d+$/, "a node identifier, P<plan>-N<seq>");
const decisionIdField = z
  .string()
  .regex(/^(?:D\d{3,}|RU-\d{3,})$/, "a decision identifier, Dnnn or RU-nnn");
const sessionField = z
  .string()
  .optional()
  .describe("Who is writing: the session's own name, recorded in the journal.");

/** P2-N171, criterion 3: every write tool's own `idempotencyKey`. */
const idempotencyField = z
  .string()
  .min(1)
  .max(200)
  .optional()
  .describe(
    "A caller-chosen key for this one call. A repeat call naming this same " +
      "tool and key, within ten minutes, answers the first call's result " +
      "again and commits nothing — for a session whose answer was lost, to " +
      "resend rather than stop with its work half done or risk a duplicate " +
      "by retrying with no key.",
  );

/** Appended to a write tool's description (P2-N081 §4): what `warnings`
 * and `warningsOmitted` carry. */
const WARNINGS_NOTE =
  "`warnings` answers, in full, the check's warnings about the node named " +
  "here and its descendants; `warningsOmitted`, when there are some, " +
  "counts the rest and names each by subject — read one in full with " +
  "`plan_read`'s `problems`.";

/** The node index (P2-N081 §1): what bare `plan_read` answers for
 * each node, bounded to `ANSWER_BUDGETS.nodeIndex` regardless of plan
 * size — no note, no outcome. */
function nodeIndexEntry(n: Node, cls: string): Record<string, unknown> {
  return {
    id: n.id,
    title: n.title,
    stage: n.stage,
    class: cls,
  };
}

/** The ten fields `plan_read` answered for every node before P2-N081;
 * now what `detail: true` answers. */
function nodeDetail(n: Node, cls: string): Record<string, unknown> {
  return {
    id: n.id,
    title: n.title,
    stage: n.stage,
    class: cls,
    outcome: n.outcome,
    parent: n.parent,
    after: n.after,
    hold: n.hold,
    start: n.start,
    done: n.done,
  };
}

/** The changed files of an execute close's pull request that lie
 * outside a resolved fence (P6-N005, child A2): a rename's two paths
 * are judged separately, each counted once. */
function outsideFenceFiles(
  files: ChangedFile[],
  resolved: ReturnType<typeof resolveFence>,
): string[] {
  const outside = new Set<string>();
  for (const f of files) {
    if (!insideFence(f.filename, resolved)) outside.add(f.filename);
    if (
      f.previousFilename !== undefined &&
      !insideFence(f.previousFilename, resolved)
    ) {
      outside.add(f.previousFilename);
    }
  }
  return [...outside];
}

/** The changed files of an execute close's pull request that lie
 * inside a node's acceptance check (P6-N006, child A2, criterion 2): a
 * rename's two paths are judged separately, each counted once. */
function insideAcceptanceCheckFiles(
  files: ChangedFile[],
  acceptanceCheck: AcceptanceCheck,
): string[] {
  const matches = (path: string): boolean =>
    acceptanceCheck.paths.some((p) => matchesFencePattern(path, p));
  const inside = new Set<string>();
  for (const f of files) {
    if (matches(f.filename)) inside.add(f.filename);
    if (f.previousFilename !== undefined && matches(f.previousFilename)) {
      inside.add(f.previousFilename);
    }
  }
  return [...inside];
}

function today(now: () => Date): string {
  return now().toISOString().slice(0, 10);
}

function timestamp(now: () => Date): string {
  return now()
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
}

/** `ts` plus `minutes`, in this file's own timestamp format — no
 * milliseconds, matching `timestamp` above (P2-N271). */
function plusMinutes(ts: string, minutes: number): string {
  return new Date(new Date(ts).getTime() + minutes * 60_000)
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
}

/** The write answer (P2-N081 §4, `ANSWER_BUDGETS.writeAnswer`): `warnings`
 * carries, in full, the check's warnings about the node the write named and
 * its descendants; `warningsOmitted`, present only when there are some,
 * counts the rest and names each by subject — the full text is always
 * `plan_read`'s `problems`. */
function writeResult(
  result: WriteResult,
  extra: Record<string, unknown>,
): ToolResult {
  return ok({
    committed: true,
    branch: result.branch,
    sha: result.sha,
    parentSha: result.parentSha,
    warnings: result.warnings.map((f) => `${f.subject ?? "-"}: ${f.message}`),
    ...(result.warningsElsewhere.length > 0
      ? {
          warningsOmitted: {
            count: result.warningsElsewhere.length,
            subjects: result.warningsElsewhere.map((f) => f.subject ?? "-"),
          },
        }
      : {}),
    // The held version this commit carries, and whether the record
    // has caught up with it (node P2-N025, C4, rule 3; this node,
    // P2-N193, criterion 13); absent with no held state configured.
    ...(result.heldVersion !== undefined
      ? { heldVersion: result.heldVersion, heldMirrored: result.heldMirrored }
      : {}),
    // The marker write or the held-state record was left running in
    // the background, the caller's own remaining time having run out
    // first (node P2-N258, criterion 2): the commit above still
    // happened: `committed` is still `true`. Absent when both
    // finished, whether or not either then failed — a thrown failure
    // is still only logged, as it always was.
    ...(result.markerDeferred ? { markerDeferred: true } : {}),
    ...(result.heldStateDeferred ? { heldStateDeferred: true } : {}),
    ...extra,
  });
}

/** What a check node resolves to for a preview: the verified node, its
 * repository, its own pull requests, and the repository's deploy
 * configuration — shared by a `verify` claim (never dispatching,
 * P2-N074/P2-N194) and `preview_reserve` (always dispatching). `"none"`
 * is not a refusal of its own (D067, P2-N194): a task whose `step` is
 * `verify` is always a check node's, so it collapses into the same
 * "no preview configured" refusal `"no-deploy"` and `"misconfigured"`
 * already name. */
type PreviewTargetResolution =
  | { readonly kind: "none" }
  | { readonly kind: "misconfigured"; readonly error: string }
  | { readonly kind: "no-deploy" }
  | {
      readonly kind: "ok";
      readonly target: {
        readonly verified: Node;
        readonly repository: string;
        readonly refs: readonly string[];
        readonly deploy: PreviewDeploy;
      };
    };

function resolvePreviewTarget(
  state: State,
  node: Node,
): PreviewTargetResolution {
  if (node.kind !== "check" || node.parent === null) return { kind: "none" };
  const verified = state.nodes.find((n) => n.id === node.parent);
  if (!verified) return { kind: "none" };
  const refs = pullRequestsOf(state, verified.id);
  if (refs.length === 0) return { kind: "none" };
  const loaded = loadPreviewDeploys();
  if (!loaded.ok) {
    return { kind: "misconfigured", error: loaded.missing.join("; ") };
  }
  const repository = repositoryOf(verified, state);
  const [owner, repo] = repository.split("/") as [string, string];
  const deploy = findPreviewDeploy(loaded.deploys, owner, repo);
  if (!deploy) return { kind: "no-deploy" };
  return { kind: "ok", target: { verified, repository, refs, deploy } };
}

/** The same default store `registerStateTools`'s own `store()` builds
 * for a project, for a caller that never registers its tools —
 * `src/httpApp.ts`'s own catch of an error that escaped every tool's
 * handling, to record it as one of the service's own symptoms
 * (P5-N113, criterion 6) against the project the request named. No
 * `getRemainingTimeMs`: a lone, best-effort write off the request's
 * own failure path never waits on the caller's remaining time. */
export function defaultStoreForProject(
  project: { owner: string; repo: string },
  now: () => Date = () => new Date(),
): StateStore {
  return new StateStore({
    reader: getDefaultCommitReader(project.owner, project.repo),
    writer: getDefaultGitWriter(project.owner, project.repo),
    now,
    marker: getDefaultVersionMarker(),
    held: getDefaultHeldStateWriter(),
  });
}

export function registerStateTools(
  server: McpServer,
  options: StateToolsOptions = {},
): void {
  const now = options.now ?? (() => new Date());
  const requireProject = (): { owner: string; repo: string } => {
    if (!options.project) {
      throw new Error(
        "registerStateTools: no project resolved (internal error — the route must resolve a project before building the server)",
      );
    }
    return options.project;
  };
  const store = (): StateStore =>
    options.store ??
    (() => {
      const { owner, repo } = requireProject();
      return new StateStore({
        reader: getDefaultCommitReader(owner, repo),
        writer: getDefaultGitWriter(owner, repo),
        now,
        marker: getDefaultVersionMarker(),
        held: getDefaultHeldStateWriter(),
        heldStateMode: readHeldStateMode(),
        getRemainingTimeMs: options.getRemainingTimeMs,
      });
    })();

  /** The store an entry `about: "orchestrator"` is copied into
   * (P5-N101, child 10, criterion 16): a fresh, best-effort store over
   * whatever project `improve.orchestratorProject` names, never this
   * request's own `store()` — a different project's commit, with no
   * post-commit check of this one's. */
  const otherProjectStore = (project: {
    owner: string;
    repo: string;
  }): StateStore =>
    options.otherProjectStore?.(project) ??
    defaultStoreForProject(project, now);

  const pullRequests = (): PullRequests =>
    options.pullRequests ??
    (() => {
      const { owner, repo } = requireProject();
      return getDefaultPullRequests(owner, repo);
    })();

  const pullRequestDetails = (): PullRequestDetails =>
    options.pullRequestDetails ??
    (() => {
      const { owner, repo } = requireProject();
      return getDefaultPullRequestDetails(owner, repo);
    })();

  /** `orchestration/orchestrator.json`'s `fenceRequired` at the
   * project's current head (P6-N005, child A2, criterion 15): false,
   * the default, when the file is absent, unreadable or does not
   * carry the key. Read before a `node_add` at stage `specified` or a
   * `specify` step's `task_close`, neither of which may leave the
   * node without a fence when it is true. */
  const isFenceRequired = async (): Promise<boolean> => {
    let text: string | null;
    try {
      text = await store().readOrchestratorSettingsAt(await store().headSha());
    } catch {
      return false;
    }
    if (text === null) return false;
    try {
      return (
        (JSON.parse(text) as { fenceRequired?: unknown }).fenceRequired === true
      );
    } catch {
      return false;
    }
  };

  /** The `measure` section of `orchestration/orchestrator.json` at the
   * project's current head (P6-N011, child A): the defaults when the
   * file is absent, unreadable or malformed. Read before a `verify`
   * close carrying findings, to check each kind against the set the
   * project fixes. */
  const measureSettings = async () => {
    try {
      const text = await store().readOrchestratorSettingsAt(
        await store().headSha(),
      );
      return parseMeasureSettings(text);
    } catch {
      return parseMeasureSettings(null);
    }
  };

  /** The `tools` section of `orchestration/orchestrator.json` at the
   * project's current head (P6-N007, child A1): the project's own
   * default list per point, read the same way `measureSettings`
   * reads its own section. Read before an execute close's fifth
   * check, to resolve a node's effective `beforeClose` list. */
  const toolsSettings = async (): Promise<ToolsSettings> => {
    try {
      const text = await store().readOrchestratorSettingsAt(
        await store().headSha(),
      );
      return parseToolsSettings(text);
    } catch {
      return parseToolsSettings(null);
    }
  };

  /** The `improve` section of `orchestration/orchestrator.json` at
   * the project's current head (P5-N101, child 5): the defaults when
   * the file is absent, unreadable or malformed. Read before
   * `improvement_group` proposes a node for a repeat cause. */
  const improveSettings = async () => {
    try {
      const text = await store().readOrchestratorSettingsAt(
        await store().headSha(),
      );
      return parseImproveSettings(text);
    } catch {
      return parseImproveSettings(null);
    }
  };

  /** The `review` section of `orchestration/orchestrator.json` at one
   * commit (P6-N009, child A1, criterion 1): the defaults when the
   * file is absent, malformed, or a GitHub read fails. Read before a
   * `verify` claim only — the one place the setting governs. */
  const readReviewSettingsAt = async (sha: string): Promise<ReviewSettings> => {
    try {
      return parseReviewSettings(await store().readOrchestratorSettingsAt(sha));
    } catch {
      return DEFAULT_REVIEW_SETTINGS;
    }
  };

  /** The journal at `sha`, for a blind read's own origin lookup
   * (P6-N069, criterion 15): never fails the read it serves — a
   * failed journal read answers `text: ""`, `error` naming why, read
   * as no origin for every decision, so each one withholds fail
   * closed (criterion 3) rather than the call failing outright. */
  const readJournalSafely = async (
    sha: string,
  ): Promise<{ text: string; error?: string }> => {
    try {
      return { text: await store().readJournalAt(sha) };
    } catch (err) {
      return { text: "", error: describeError(err) };
    }
  };

  /** One of a withholding claim's two documents, `docs.plan` or
   * `docs.spec` (criterion 5): `null` when the node carries none,
   * `{ error }` when the App's read failed (criterion 8, never fatal
   * to the claim), or the text itself, cut at `maxBytes` with one
   * line naming what was dropped. */
  const readCriteriaDoc = async (
    path: string | null,
    sha: string,
    maxBytes: number,
  ): Promise<{ text: string } | { error: string } | null> => {
    if (path === null) return null;
    try {
      const text = await store().readDocumentAt(sha, path);
      return { text: cutDocument(text, maxBytes).text };
    } catch (err) {
      return { error: describeError(err) };
    }
  };

  /** Child A1, the withholding verify claim: on, a `verify` claim's
   * `files`, `patch` and `criteria` — and the marks that replace the
   * worker's own account — in place of the node's own pull requests
   * and task summaries. `undefined` whenever the setting is off, the
   * node is not a check node's (verify always claims one), or the
   * caller did not ask for pull requests at all (criterion 2: the
   * claim is then P2-N087's, unchanged, down to the last key). */
  const applyWithholding = async (
    state: State,
    node: Node,
    verification: PullRequestDetailsAnswer | undefined,
    review: ReviewSettings,
    sha: string,
  ): Promise<
    | {
        pullRequests: PullRequestDetailsAnswer;
        criteria: {
          plan: { text: string } | { error: string } | null;
          spec: { text: string } | { error: string } | null;
        };
        extraTasks: EnvelopeTask[];
      }
    | undefined
  > => {
    if (
      !review.withholdWorkerAccount ||
      verification === undefined ||
      node.kind !== "check" ||
      node.parent === null
    ) {
      return undefined;
    }
    const readable = await Promise.all(
      verification.readable.map(async (pr) => {
        try {
          const changed = await pullRequests().changedFiles(pr.ref);
          const files = changed.map((f) => ({
            path: f.filename,
            status: f.status ?? "modified",
            ...(f.previousFilename !== undefined
              ? { previousPath: f.previousFilename }
              : {}),
            additions: f.additions ?? 0,
            deletions: f.deletions ?? 0,
          }));
          const { patch } = cutPatch(changed, review.diffBytes);
          return { ...pr, description: WITHHELD, files, patch };
        } catch (err) {
          return {
            ...pr,
            description: WITHHELD,
            filesUnreadable: describeError(err),
          };
        }
      }),
    );
    const criteria = {
      plan: await readCriteriaDoc(node.docs.plan, sha, review.documentBytes),
      spec: await readCriteriaDoc(node.docs.spec, sha, review.documentBytes),
    };
    const extraTasks: EnvelopeTask[] = allTasks(state, node.parent).map((t) =>
      t.step === "execute" && t.summary !== null
        ? { ...t, summary: WITHHELD }
        : t,
    );
    return {
      pullRequests: { readable, unreadable: verification.unreadable },
      criteria,
      extraTasks,
    };
  };

  const previewDispatch = (): PreviewDispatch =>
    options.previewDispatch ??
    (() => {
      const { owner, repo } = requireProject();
      return getDefaultPreviewDispatch(owner, repo);
    })();

  /** The tool-run client for `repo` (P6-N007, child A2): one App
   * token per repository, like `previewDispatch` above, but keyed by
   * the node's own repository rather than the project's — a node's
   * tools dispatch in the repository its work is claimed from. */
  const toolRun = (
    owner: string,
    repo: string,
  ): ToolDispatch & ToolRunReader & ToolReportReader =>
    options.toolRun ?? getDefaultToolRun(owner, repo);

  /** The merged node's `afterMerge` tools, dispatched beside
   * `appendMergeWatchLines` at each of the three merges this file
   * makes (P6-N007, child A4, criterion 1): one dispatch per merge
   * commit and effective tool, through A2's own module. Never lets a
   * dispatch failure affect the merge, which already committed
   * (criterion 3) — caught and logged here, as `dispatchAfterMergeTools`
   * itself already does for one tool's own failure; this catches
   * anything above that, such as the settings read. */
  const dispatchAfterMergeToolsFor = async (
    state: State,
    node: Node,
    mergeCommits: readonly { ref: string; sha: string }[],
    task: string | null,
  ): Promise<void> => {
    if (mergeCommits.length === 0) return;
    try {
      const settings = await toolsSettings();
      const workflows = effectiveTools(node, "afterMerge", settings);
      if (workflows.length === 0) return;
      const { owner: projectOwner, repo: projectRepo } = requireProject();
      const nodeRepository = repositoryOf(node, state);
      const resolvedFence = node.fence ? resolveFence(state, node.fence) : null;
      await dispatchAfterMergeTools(
        {
          getToolRun: toolRun,
          defaultBranch: (repo) => pullRequests().defaultBranch(repo),
          readJournal: async () =>
            store().readJournalAt(await store().headSha()),
          appendJournalLine: (message, buildLine) =>
            store().appendJournalLine(message, buildLine),
          now,
        },
        mergeCommits,
        { id: node.id, title: node.title, stage: node.stage },
        workflows,
        task,
        {
          project: `${projectOwner}/${projectRepo}`,
          repository: nodeRepository,
          fence: resolvedFence
            ? {
                name: node.fence!,
                include: resolvedFence.include,
                exclude: resolvedFence.exclude,
              }
            : null,
          acceptanceCheck: node.acceptanceCheck
            ? { paths: node.acceptanceCheck.paths }
            : null,
        },
      );
    } catch (err) {
      await recordServiceError(
        (message, buildLine) => store().appendJournalLine(message, buildLine),
        "after-merge-tool-dispatch",
        err,
        { node: node.id, task },
      );
    }
  };

  const previewReadRuntime = (): PreviewReadRuntime =>
    options.previewRead ?? {
      getToken: (secretName: string) => getFireToken(secretName),
      now,
    };

  const showcaseFiles = (): ShowcaseFileReader =>
    options.showcaseFiles ?? getDefaultShowcaseFiles();

  // Lazy, like `store()` and `pullRequests()` above, and for the same
  // reason: building the default runtime touches GitHub App
  // configuration (it shares the commit reader `plan_read` uses), and
  // a deployment missing that configuration — or a test that gives
  // neither a project nor its own runtime — must still serve every
  // other tool rather than fail at server construction.
  const fireRuntime = (): FireRuntime | undefined =>
    options.fire ??
    (options.project ? defaultFireRuntime(options.project, now) : undefined);

  const watchRuntime = (): WatchRuntime | undefined =>
    options.watch ??
    (options.project ? defaultWatchRuntime(options.project, now) : undefined);

  const triagerRuntime = (): TriagerRuntime | undefined =>
    options.triager ??
    (options.project ? defaultTriagerRuntime(options.project, now) : undefined);

  /** Fires the `pull-request` watches of a node whose pull request
   * just merged (P5-N033, "the node reaches... its pull requests
   * merge"): called right after `appendMergeWatchLines`, never a
   * state-file write of its own. Built by the same factory a checks
   * run uses for its own instance (`src/checks/default.ts`), so
   * neither path duplicates the logic (node P2-N276). */
  const checkPullRequestWatches = makeCheckPullRequestWatches(
    store,
    watchRuntime,
  );

  /** One of the service's own symptoms (P5-N113, criterion 6): a
   * `task_close` call this tool call is about to answer with a
   * refusal — `result.isError`, set by `toolError` whichever refusal
   * returned it, an inline one or a thrown `NotFoundError` caught by
   * `run`. A separate commit, after the refused one answered nothing
   * (the refusal's own write committed nothing): never lets a failure
   * here change what the caller already got. */
  const recordRefusedTaskClose = async (
    taskId: string,
    message: string,
  ): Promise<void> => {
    try {
      const read = await store().read();
      const task = read.state?.tasks.find((t) => t.id === taskId);
      const where = task ? `${task.node} (${task.step})` : "an unresolved node";
      const text =
        `task_close for ${taskId} on ${where} refused at ${timestamp(now)}: ${message}`.slice(
          0,
          IMPROVEMENT_TEXT_MAX_CHARS,
        );
      await store().write(
        `refused task_close symptom recorded (${taskId})`,
        (state) =>
          addImprovementEntry(
            state,
            {
              place: task ? { node: task.node } : { task: taskId },
              text,
              source: "service",
              session: "service",
            },
            timestamp(now),
          ).event,
      );
    } catch (err) {
      await recordServiceError(
        (message, buildLine) => store().appendJournalLine(message, buildLine),
        "refused-task-close-symptom-recording",
        err,
        { task: taskId },
      );
    }
  };

  /** The triager's settings at one commit, for `decision_close`'s own
   * `mayClose` verification (P5-N044, criterion 13) — read through the
   * same `triagerRuntime` the triager check itself uses
   * (`src/model/postCommitChecks.ts`), so a test that injects
   * `options.triager` exercises both with one fake. Any failure to
   * read (no runtime available, or the file itself unreadable past a
   * missing-file 404) answers null: `mayClose` is then unavailable,
   * never guessed at. */
  const readTriagerSettingsAt = async (
    sha: string,
  ): Promise<ReturnType<typeof parseTriagerSettings> | null> => {
    let runtime: TriagerRuntime | undefined;
    try {
      runtime = triagerRuntime();
    } catch {
      return null;
    }
    if (!runtime) return null;
    try {
      return parseTriagerSettings(
        await readSettingsText(runtime.settingsReader, sha),
      );
    } catch {
      return null;
    }
  };

  /** The merge rule setting at one commit (P6-N008, "The setting"):
   * read through the store, which answers the file's text or null at
   * a 404 only — anything else, and `parseMergeRuleSetting`'s own
   * refusal on a malformed value, is thrown, never swallowed into a
   * default (RU-013, F1). Unlike the triager's, fire's and watch's
   * own settings readers, there is no disabled fallback here: a
   * caller that cannot resolve a real answer must not guess one. */
  const readMergeRuleSettingAt = async (sha: string): Promise<MergeRule> =>
    parseMergeRuleSetting(await store().readSettingsAt(sha));

  /** The four post-commit checks, the backlog resume and their shared
   * dispatch (node P2-N276, criterion 10): `src/model/postCommitChecks.ts`,
   * built once over this request's own lazy runtimes, so a check kind
   * resumed later runs exactly the function a fresh write would have
   * run. Used only by the in-request fallback (`afterWrite` and
   * `task_next`'s stale close) below — a checks run builds its own
   * instance, over a message's project rather than this request's,
   * through `src/checks/default.ts`'s matching factory. */
  const postCommitChecks = createPostCommitChecks({
    store,
    now,
    fireRuntime,
    watchRuntime,
    triagerRuntime,
    checkPullRequestWatches,
    getRemainingTimeMs: options.getRemainingTimeMs,
    marginMs: CHECK_TIME_MARGIN_MS,
  });

  /** The checks queue's send side (node P2-N276, criterion 2):
   * production reads `CHECKS_QUEUE_URL`; a test supplies its own
   * `ChecksQueueSender`, or none, for the in-request fallback's own
   * "no queue configured" case (criterion 8) — every existing test,
   * and every local run, until a deployment takes this node's one
   * template change. */
  const checksQueue = (): ChecksQueueSender | undefined =>
    options.checksQueue ?? getDefaultChecksQueue();

  /** The heartbeat's own queue and tick record (node P2-N293,
   * specification §5): both must be configured for a write to seed
   * anything — with no queue, there is nothing to send on; with no
   * record store, a tick could not record its own time anyway, so
   * every write would seed a duplicate forever. */
  const heartbeatQueue = (): HeartbeatQueueSender | undefined =>
    options.heartbeatQueue ?? getDefaultHeartbeatQueue();
  const heartbeatRecordStore = (): HeartbeatRecordStore | undefined =>
    options.heartbeatStore ?? getDefaultHeartbeatRecordStore();

  /** Seeds the heartbeat for the write's own project when it has gone
   * stale (`src/fire/heartbeatSeed.ts`): never thrown — a heartbeat
   * failure must never turn a committed write into a tool error, the
   * same rule `sendChecksMessage` keeps. */
  const seedHeartbeat = async (): Promise<boolean> => {
    const queue = heartbeatQueue();
    const recordStore = heartbeatRecordStore();
    if (!queue || !recordStore) return false;
    const { owner, repo } = requireProject();
    return maybeSeedHeartbeat(owner, repo, { queue, recordStore }, now);
  };

  /** Sends one checks message for `entry`, answering whether it
   * reached the queue: `false` with no queue configured at all, or
   * after the send's own retries are spent (`src/checks/queue.ts`).
   * Never thrown — the caller takes the in-request fallback either
   * way (specification §5). */
  const sendChecksMessage = async (entry: {
    sha: string;
    parentSha: string;
    session: string | null;
  }): Promise<boolean> => {
    const queue = checksQueue();
    if (!queue) return false;
    const { owner, repo } = requireProject();
    return queue.send({
      kind: "checks",
      owner,
      repo,
      sha: entry.sha,
      parentSha: entry.parentSha,
      session: entry.session,
    });
  };

  /** Runs the in-request fallback for `entry` — today's path,
   * unchanged (specification §5): resumes whatever an earlier write's
   * checks could not finish, then runs this write's own four, and
   * journals whatever still does not finish as one `checks-deferred`
   * line, for a later write's own checks (or a checks run, once a
   * queue is configured) to resume. */
  const runChecksInRequest = async (entry: {
    sha: string;
    parentSha: string;
    session: string | null;
  }): Promise<void> => {
    await postCommitChecks.resumePending();
    const deferredKinds = await postCommitChecks.runFor(entry);
    if (deferredKinds.length > 0) {
      try {
        await store().appendJournalLine(
          `checks deferred: ${deferredKinds.join(", ")}`,
          () =>
            checksDeferredLine({
              ts: timestamp(now),
              sha: entry.sha,
              parentSha: entry.parentSha,
              session: entry.session,
              checks: deferredKinds,
            }),
        );
      } catch (err) {
        await recordServiceError(
          (message, buildLine) => store().appendJournalLine(message, buildLine),
          "checks-deferred-append",
          err,
          { sha: entry.sha },
        );
      }
    }
  };

  /** `writeResult`, recorded to the idempotency ledger at once
   * (P2-N206 criterion 1, `recordIdempotentResult`) — never held for
   * the post-commit checks, which this request no longer waits on at
   * all once a queue is configured (node P2-N276, criterion 1): one
   * message is sent, naming the sha whose checks are owed, and the
   * request returns. With no queue configured, or the send's own
   * retries spent, the in-request fallback runs exactly as it always
   * has (criterion 8). Every write tool but `task_cost` returns
   * through this: a task's measured cost never moves a node's stage,
   * so no step is ever newly offered by it and nothing it touches can
   * make a watch or the triager's own events come true either
   * (`task_cost` calls `recordIdempotentResult` itself). */
  const afterWrite = async (
    result: WriteResult,
    extra: Record<string, unknown>,
    session?: string,
    idempotency?: Idempotency,
  ): Promise<ToolResult> => {
    const final = writeResult(result, extra);
    await recordIdempotentResult(idempotency, final);
    const entry = {
      sha: result.sha,
      parentSha: result.parentSha,
      session: session ?? null,
    };
    const startedAt = Date.now();
    const queued = await sendChecksMessage(entry);
    logWriteStep("checks-queued", Date.now() - startedAt, {
      sha: entry.sha,
      deferred: !queued,
    });
    if (!queued) {
      await runChecksInRequest(entry);
    }
    // The heartbeat's own re-seed (node P2-N293, specification §5):
    // after the checks message, never before it, and never thrown —
    // a heartbeat failure must not affect a write that already
    // committed. `task_cost` does not come through `afterWrite` and
    // so does not seed; it moves no stage and offers no step, so it
    // has nothing to seed for.
    const heartbeatStartedAt = Date.now();
    const sent = await seedHeartbeat();
    logWriteStep("heartbeat-seed", Date.now() - heartbeatStartedAt, { sent });
    return final;
  };

  /** A write to nodes or decisions by a session: under an open task,
   * or on the owner's instruction; the commit and the journal say
   * which. The view's own writes do not come through here. */
  const guardedWrite = (
    input: Authority,
    message: string,
    mutate: (state: State, context: { baseSha: string }) => WriteEvent,
    step?: (state: State, context: { baseSha: string }) => Promise<void> | void,
  ): Promise<WriteResult> =>
    store().write(
      `${message}${input.task ? ` (${input.task})` : input.ownerInstruction ? " (no task: the owner's instruction)" : ""}`,
      (state, context) => {
        const authority = authorize(state, input);
        const event = mutate(state, context);
        return {
          ...event,
          task: authority.task ?? event.task,
          note: event.note + authority.note,
        };
      },
      step,
    );

  const run = async (fn: () => Promise<ToolResult>): Promise<ToolResult> => {
    try {
      return await fn();
    } catch (err) {
      return toolError(describeError(err));
    }
  };

  /** An open write's own idempotency identity, carried from
   * `withIdempotency` down to `afterWrite` (or, for `task_cost`,
   * `recordIdempotentResult` directly): the tool and key the caller
   * gave, and `argsHash` of everything else in its call. */
  type Idempotency = { tool: string; key: string; argsHash: string };

  /** `Idempotency` for `afterWrite`, or `undefined` with no key — the
   * call site's own small bit of plumbing between `withIdempotency`'s
   * `argsHash` and `afterWrite`'s fourth argument. */
  const idempotencyFor = (
    tool: string,
    key: string | undefined,
    argsHash: string | undefined,
  ): Idempotency | undefined =>
    key === undefined ? undefined : { tool, key, argsHash: argsHash! };

  /** Records `final`'s own structured content to the idempotency
   * ledger (P2-N206 criterion 1), one commit, right after the write it
   * answers for has already landed — never only after the slow,
   * best-effort post-commit checks (fire, watch, run-done, triager)
   * have also run, the gap that let T733's answer go missing on
   * eed3469 (P2-N206, the node's own note). A failure to append is
   * logged, not thrown: a lookup miss here costs at most one needless
   * resend, never a wrong answer, and never turns a successful write
   * into a tool error. No-op with no `idempotency` (no key was given). */
  const recordIdempotentResult = async (
    idempotency: Idempotency | undefined,
    final: ToolResult,
  ): Promise<void> => {
    if (idempotency === undefined) return;
    // Its own `idempotency` write-step line (node P2-N276, criterion
    // 16): this append is itself a commit, 4 to 9 seconds of
    // post-commit work now that the checks no longer run in the
    // request, so the step log says what it cost.
    const sha =
      typeof final.structuredContent?.sha === "string"
        ? (final.structuredContent.sha as string)
        : undefined;
    const startedAt = Date.now();
    try {
      await store().appendJournalLine(
        `${idempotency.tool}: idempotency key recorded`,
        () =>
          idempotentResultLine({
            ts: timestamp(now),
            tool: idempotency.tool,
            key: idempotency.key,
            argsHash: idempotency.argsHash,
            result: final.structuredContent ?? {},
          }),
      );
    } catch (err) {
      await recordServiceError(
        (message, buildLine) => store().appendJournalLine(message, buildLine),
        "idempotency-record",
        err,
      );
    } finally {
      logWriteStep("idempotency", Date.now() - startedAt, { sha });
    }
  };

  /** Wraps one write tool's whole call in its own `idempotencyKey`
   * (P2-N171 criterion 3; P2-N206 criteria 1-2): with no key, `perform`
   * just runs, given `undefined` in place of an `argsHash`. With one, a
   * matching, still-fresh `idempotent-result` line naming the same
   * `argsHash` (`hashArgs` of `input` minus `idempotencyKey` itself)
   * answers the first call's own result again, and `perform` never
   * runs — `node_add` never adds a second node, nor does any other
   * write tool repeat its commit. The same key naming a line whose
   * `argsHash` differs is a different call reusing the key: refused
   * outright, never run and never answered from the old line. `perform`
   * itself records its own result, immediately after its commit lands
   * (`recordIdempotentResult`, called from `afterWrite` or, for
   * `task_cost`, directly) — never here, and never only once `perform`
   * has otherwise finished, so the record is never the one thing left
   * waiting on the slow part of the answer. A failure to read the
   * lookup itself is logged, not thrown — a lookup miss here costs at
   * most one needless resend, never a wrong answer. */
  const withIdempotency = async (
    tool: string,
    key: string | undefined,
    input: Record<string, unknown>,
    perform: (argsHash: string | undefined) => Promise<ToolResult>,
  ): Promise<ToolResult> => {
    if (key === undefined) return perform(undefined);
    const argsOnly: Record<string, unknown> = { ...input };
    delete argsOnly.idempotencyKey;
    const argsHash = hashArgs(argsOnly);
    try {
      const headSha = await store().headSha();
      const journalText = await store().readJournalAt(headSha);
      const latest = latestIdempotentResultLine(
        parseIdempotentResults(journalText),
        tool,
        key,
        now(),
      );
      if (latest !== null) {
        if (latest.argsHash !== undefined && latest.argsHash !== argsHash) {
          return toolError(
            `refused: the idempotency key ${JSON.stringify(key)} was already used for ${tool} with different arguments. Nothing was committed.`,
          );
        }
        return ok(latest.result);
      }
    } catch (err) {
      await recordServiceError(
        (message, buildLine) => store().appendJournalLine(message, buildLine),
        "idempotency-lookup",
        err,
      );
    }
    return perform(argsHash);
  };

  server.registerTool(
    "plan_read",
    {
      title: "Read the plan",
      description:
        "Reads orchestration/state.json of the coordinating repository at a ref " +
        "(default: the default branch). Bare, `nodes` answers each node as the " +
        "node index — `id`, `title`, `stage`, `class` only, under a budget that " +
        "does not grow with plan size; pass `detail: true` to answer instead the " +
        "ten fields this tool answered before P2-N081 (adds `outcome`, `parent`, " +
        "`after`, `hold`, `start`, `done`). `node` answers that one node whole — " +
        "its note, tasks, decisions, children and `neededBy` — under no budget. " +
        "Bare, `fences` answers the named-fence registry, each name with its " +
        "kind, root or derived; pass `fence` to answer instead that one fence's " +
        "own record and its resolved `include`, `exclude` and `roles`. " +
        "`problems` names every check finding's subject, severity and invariant, " +
        "whole: a write tool's own `warnings` and `warningsOmitted` bound to one " +
        "node read in full here. Carries the commit SHA the file was read at.",
      inputSchema: {
        ref: z
          .string()
          .optional()
          .describe("A branch, tag or SHA; default: the default branch."),
        node: nodeId.optional().describe("One node to answer in full."),
        fence: z
          .string()
          .regex(FENCE_NAME)
          .optional()
          .describe(
            "One fence to answer in full: its own record and its resolved " +
              "include, exclude and roles.",
          ),
        detail: z
          .boolean()
          .optional()
          .describe(
            "Bare only: answer every node's ten fields (today's default before " +
              "P2-N081) instead of the four-field node index. Ignored with `node`.",
          ),
        session: sessionField,
      },
    },
    async ({ ref, node, fence, detail, session }) =>
      run(async () => {
        const read = await store().read(ref);
        if (read.state === null) {
          return toolError(
            `orchestration/state.json at ${read.sha} does not validate:\n${findingsText(read.findings)}`,
          );
        }
        const state = read.state;
        const classes = classifyAll(state);
        const counts: Record<string, number> = {};
        for (const cls of classes.values())
          counts[cls] = (counts[cls] ?? 0) + 1;
        const base = {
          ref: read.ref,
          sha: read.sha,
          fetchedAt: read.fetchedAt,
          project: state.project,
          counts,
          problems: read.findings.map(findingText),
        };
        if (fence !== undefined) {
          const f = state.fences?.[fence];
          if (!f) {
            return toolError(
              `no fence ${fence} in orchestration/state.json at ${read.sha}`,
            );
          }
          const resolved = resolveFencePure(state, fence);
          return ok({
            ...base,
            fence: {
              name: fence,
              ...f,
              ...(resolved ? { resolved } : {}),
            },
          });
        }
        if (node !== undefined) {
          const n = state.nodes.find((x) => x.id === node);
          if (!n)
            return toolError(
              `no node ${node} in orchestration/state.json at ${read.sha}`,
            );
          // So a reviewer can read a verify claim's pull requests
          // again later in the run, for instance after waiting for
          // checks, without reopening the task (P2-N087) — withheld
          // exactly as the claim itself was, so the two never disagree
          // (P6-N009, child A1).
          const verification = await verificationPullRequests(state, n, true);
          // P6-N069, criteria 7 and 11: the window a blind read of `n`
          // falls in, cheap and I/O-free — the settings file is read
          // only when `n` could possibly be blind, so a node outside
          // every verification answers exactly as before, no new read.
          const window = verificationWindow(state, n.id);
          const reviewSettings =
            n.kind === "check" || window.length > 0
              ? await readReviewSettingsAt(read.sha)
              : undefined;
          const withholding = reviewSettings
            ? await applyWithholding(
                state,
                n,
                verification,
                reviewSettings,
                read.sha,
              )
            : undefined;
          const blind = blindRead(
            state,
            n.id,
            session,
            reviewSettings?.withholdWorkerAccount ?? false,
          );
          let decisions: unknown[] = state.decisions.filter(
            (d) => d.node === n.id,
          );
          let tasks = state.tasks.filter((t) => t.node === n.id);
          let journalUnreadable: string | undefined;
          if (blind.blind) {
            const journal = await readJournalSafely(read.sha);
            journalUnreadable = journal.error;
            const classified = classifyDecisionsOfNode(
              state,
              journal.text,
              n.id,
            );
            decisions = decisions.map((d) => {
              const decision = d as Decision;
              const mark = classified.get(decision.id);
              return mark?.withhold
                ? withholdDecisionRecord(decision, mark.reason)
                : decision;
            });
            tasks = tasks.map((t) => withholdExecuteTaskAccount(t));
          }
          return ok({
            ...base,
            node: {
              ...n,
              class: classes.get(n.id),
              classLabel: NODE_CLASS_LABELS[classes.get(n.id)!],
              children: state.nodes
                .filter((c) => c.parent === n.id)
                .map((c) => c.id),
              neededBy: state.nodes
                .filter((c) => c.after.includes(n.id))
                .map((c) => c.id),
              tasks,
              decisions,
              ...(verification
                ? { pullRequests: withholding?.pullRequests ?? verification }
                : {}),
              ...(withholding?.criteria
                ? { criteria: withholding.criteria }
                : {}),
              ...(blind.blind && blind.reason
                ? { accountWithheld: blind.reason }
                : {}),
              ...(journalUnreadable !== undefined ? { journalUnreadable } : {}),
            },
          });
        }
        return ok({
          ...base,
          nodes: state.nodes.map((n) =>
            detail
              ? nodeDetail(n, classes.get(n.id)!)
              : nodeIndexEntry(n, classes.get(n.id)!),
          ),
          openDecisions: state.decisions.filter((d) => d.chosen === null),
          openTasks: state.tasks.filter((t) => t.status === "open"),
          fences: Object.entries(state.fences ?? {}).map(([name, f]) => ({
            name,
            kind: f.derivesFrom === null ? "root" : "derived",
          })),
        });
      }),
  );

  server.registerTool(
    "open_decisions",
    {
      title: "The open decisions",
      description:
        "Answers every open decision — or, with `node`, one node's own — without " +
        "reading the whole state file: each with the node's title, the question, " +
        "options and default, and the task and session that raised it.",
      inputSchema: {
        ref: z
          .string()
          .optional()
          .describe("A branch, tag or SHA; default: the default branch."),
        node: nodeId
          .optional()
          .describe("Answer only this node's own open decisions."),
        session: sessionField,
      },
    },
    async ({ ref, node, session }) =>
      run(async () => {
        const read = await store().read(ref);
        if (read.state === null) {
          return toolError(
            `orchestration/state.json at ${read.sha} does not validate:\n${findingsText(read.findings)}`,
          );
        }
        const state = read.state;
        if (node !== undefined && !state.nodes.some((n) => n.id === node)) {
          return toolError(
            `no node ${node} in orchestration/state.json at ${read.sha}`,
          );
        }
        const open = state.decisions.filter(
          (d) => d.chosen === null && (node === undefined || d.node === node),
        );
        // P6-N069, criterion 12: the setting is read only when some
        // open decision's own node could possibly be blind — a plan
        // with no decision anywhere near a verification answers
        // exactly as before, no new read.
        const nodesInvolved = new Set(
          open
            .map((d) => d.node)
            .filter((n): n is string => n !== null)
            .filter((n) => verificationWindow(state, n).length > 0),
        );
        const reviewSettings =
          nodesInvolved.size > 0
            ? await readReviewSettingsAt(read.sha)
            : undefined;
        const settingOn = reviewSettings?.withholdWorkerAccount ?? false;
        // Criterion 15: a failed journal read never fails this call —
        // named below, and every decision classifies as unreadable,
        // fail closed (criterion 3).
        const journal = await readJournalSafely(read.sha);
        const origins = originsOfDecisions(journal.text, open);
        const classified = classifyDecisions(state, journal.text);
        const titleOf = new Map(state.nodes.map((n) => [n.id, n.title]));
        return ok({
          ref: read.ref,
          sha: read.sha,
          fetchedAt: read.fetchedAt,
          ...(journal.error !== undefined
            ? { journalUnreadable: journal.error }
            : {}),
          decisions: open.map((d) => {
            const origin = origins.get(d.id) ?? { task: null, session: null };
            const blind =
              d.node !== null
                ? blindRead(state, d.node, session, settingOn)
                : { blind: false };
            const mark = classified.get(d.id);
            const record: Record<string, unknown> = {
              id: d.id,
              node: d.node,
              nodeTitle: d.node === null ? null : (titleOf.get(d.node) ?? null),
              question: d.question,
              options: d.options,
              default: d.default,
              rationale: d.rationale,
              task: origin.task,
              session: origin.session,
              ...(d.replaces ? { replaces: d.replaces } : {}),
            };
            return blind.blind && mark?.withhold
              ? withholdDecisionRecord(record, mark.reason)
              : record;
          }),
        });
      }),
  );

  server.registerTool(
    "preview_read",
    {
      title: "Read a preview",
      description:
        "Reads a pull request's preview for a reviewer (P2-N127): `GET /health`, " +
        "the identity (commit, project, invoked qualifier) `service_identity` " +
        "answers, the pull request's expected commit (its `merge_commit_sha`) " +
        "and whether the two agree, and, when named, one further call's own " +
        "result (D297: any tool the preview serves, writes included). Answers " +
        "only for a check node whose `verify` task the calling session holds " +
        "open, refusing any other node or caller by naming why; never carries " +
        "the token. One reading per call: it polls nothing. A disagreeing " +
        "commit is not an error — the answer names both commits and the " +
        "seconds to wait before reading again.",
      inputSchema: {
        nodeId: nodeId.describe("The check node, or the node it verifies."),
        session: z
          .string()
          .min(1)
          .describe(
            "Who is calling: must match the open verify task's own session " +
              "(self-asserted, as every session in the journal is).",
          ),
        pullRequest: z
          .string()
          .optional()
          .describe(
            "Which of the verified node's pull requests to read; required " +
              "when it carries more than one.",
          ),
        call: z
          .object({
            name: z.string().min(1),
            arguments: z.record(z.string(), z.unknown()).optional(),
          })
          .optional()
          .describe(
            "One further tool call to make against the preview, after the " +
              "identity call, answered as `call` under this answer's own budget.",
          ),
      },
    },
    async ({ nodeId: nId, session, pullRequest, call }) =>
      run(async () => {
        const read = await store().read();
        if (read.state === null) {
          return toolError(
            `orchestration/state.json at ${read.sha} does not validate:\n${findingsText(read.findings)}`,
          );
        }
        const state = read.state;
        const named = state.nodes.find((n) => n.id === nId);
        if (!named) return toolError(`no node ${nId}`);
        const checkNode =
          named.kind === "check"
            ? named
            : state.nodes.find(
                (n) => n.kind === "check" && n.parent === named.id,
              );
        if (!checkNode) {
          return toolError(
            `${nId}: neither it nor its parent is a check node; preview_read ` +
              "answers a reading only for a check node's own verify task",
          );
        }
        const openTask = state.tasks.find(
          (t) => t.node === checkNode.id && t.status === "open",
        );
        if (!openTask) {
          return toolError(`${checkNode.id} has no open task`);
        }
        if (openTask.step !== "verify") {
          return toolError(
            `${checkNode.id}'s open task (${openTask.id}) is ${openTask.step}, not verify`,
          );
        }
        if (!openTask.session || openTask.session !== session) {
          return toolError(
            `${checkNode.id}'s open task (${openTask.id}) was not opened by this session`,
          );
        }
        const verifiedId = checkNode.parent;
        if (verifiedId === null) {
          return toolError(`${checkNode.id} has no parent to verify`);
        }
        const verified = state.nodes.find((n) => n.id === verifiedId);
        if (!verified) return toolError(`no node ${verifiedId}`);
        const refs = pullRequestsOf(state, verifiedId);
        if (refs.length === 0) {
          return toolError(`${verifiedId} has no pull request`);
        }
        let ref: string;
        if (refs.length > 1) {
          if (!pullRequest) {
            return toolError(
              `${verifiedId} has more than one pull request (${refs.join(", ")}); ` +
                "name one as pullRequest",
            );
          }
          if (!refs.includes(pullRequest)) {
            return toolError(
              `${pullRequest} is not one of ${verifiedId}'s pull requests (${refs.join(", ")})`,
            );
          }
          ref = pullRequest;
        } else {
          ref = refs[0]!;
          if (pullRequest && pullRequest !== ref) {
            return toolError(
              `${pullRequest} is not one of ${verifiedId}'s pull requests (${ref})`,
            );
          }
        }
        const [owner, repo] = repositoryOf(verified, state).split("/") as [
          string,
          string,
        ];
        const loaded = loadPreviewDeploys();
        if (!loaded.ok) {
          return toolError(`preview not checked: ${loaded.missing.join("; ")}`);
        }
        const deploy = findPreviewDeploy(loaded.deploys, owner, repo);
        if (!deploy) {
          return toolError(`no PREVIEW_DEPLOYS item for ${owner}/${repo}`);
        }
        if (!deploy.tokenSecret || !deploy.projectPath) {
          return toolError(
            `${owner}/${repo}: no reading configured (PREVIEW_DEPLOYS has no ` +
              "token secret and project path for it)",
          );
        }
        const expectedCommit = await (async (): Promise<string | null> => {
          try {
            const details = await pullRequestDetails().describe([ref]);
            return (
              details.readable.find((d) => d.ref === ref)?.mergeCommitSha ??
              null
            );
          } catch {
            return null;
          }
        })();
        const reading = await readPreview(
          {
            endpoint: deploy.endpoint,
            projectPath: deploy.projectPath,
            tokenSecret: deploy.tokenSecret,
          },
          expectedCommit,
          ref,
          previewReadRuntime(),
          call,
        );
        return ok({
          ...boundReading(reading, ANSWER_BUDGETS.previewReading.bytes!),
        });
      }),
  );

  server.registerTool(
    "project_reset",
    {
      title: "Reset this project's state",
      description:
        "Overwrites this endpoint's own project — the state file, its " +
        "three renderings and the journal, in one commit — with a complete " +
        "state document given here (P2-N196). Outside the task loop: no " +
        "task, no node. Never reads the project's own current state file, " +
        "so it succeeds even when that file does not validate (D293's " +
        "case). The current month's journal file ends up holding this " +
        "reset's own state-written line alone; the previous month's file " +
        "is emptied when it exists, never created when it does not. " +
        "Refused, nothing committed: `repository` names a project other " +
        "than this endpoint's own, naming both; this endpoint's own " +
        "project is not in RESETTABLE_PROJECTS (absent or empty in " +
        "production by default), naming it; or `state` fails to parse or " +
        "check, naming the findings. No code here branches on a " +
        "repository name (D067): everything repository-shaped comes from " +
        "RESETTABLE_PROJECTS.",
      inputSchema: {
        repository: z
          .string()
          .regex(/^[\w.-]+\/[\w.-]+$/, "owner/repo")
          .describe(
            "The project this call means to reset: refused unless it is " +
              "this endpoint's own project, naming both.",
          ),
        state: z
          .string()
          .min(1)
          .describe(
            "A complete state document — orchestration/state.json's own " +
              "text, not a path to it.",
          ),
        session: z
          .string()
          .min(1)
          .describe(
            "Who is calling: recorded on the reset's own journal line.",
          ),
      },
    },
    async ({ repository, state, session }) =>
      run(async () => {
        const { owner, repo } = requireProject();
        const own = `${owner}/${repo}`;
        if (repository !== own) {
          return toolError(
            `refused: this endpoint's own project is ${own}, not ${repository}; ` +
              "nothing was committed",
          );
        }
        const loaded = loadResettableProjects();
        if (!loaded.ok) {
          return toolError(
            `project_reset refused: ${loaded.missing.join("; ")}`,
          );
        }
        if (!isResettableProject(loaded.projects, owner, repo)) {
          return toolError(
            `refused: ${own} is not in RESETTABLE_PROJECTS (required: ${own} ` +
              `on the list; found: ${loaded.projects.length > 0 ? loaded.projects.join(", ") : "(empty)"}); nothing was committed`,
          );
        }
        const result = await store().resetState(
          `project_reset (${session})`,
          state,
          { session, note: `reset by ${session}` },
        );
        return writeResult(result, {});
      }),
  );

  server.registerTool(
    "criteria_from_notes",
    {
      title: "Backfill criteria from notes",
      description:
        "A maintenance tool beside `project_reset` (docs/specs/" +
        "p5-n092-criterion-status.md, The note migration): in one commit, " +
        "writes the `criteria` field on every work node whose note answers " +
        "a list by the rule src/model/criteriaFromNote.ts states, unless " +
        "the node already carries the field or another session's task is " +
        "open on it — that node is skipped and named, with the reason. " +
        "Takes no criteria data: it reads the notes itself, and edits no " +
        "note and no other field. Answers, and journals, the count " +
        "written, the count already carrying the field, and every skipped " +
        "node with its reason; run a second time, it writes nothing and " +
        "says so.",
      inputSchema: {
        task: z
          .string()
          .regex(/^T\d{3,}$/)
          .describe(
            "The open task this write is part of: claim a node with task_open first.",
          ),
        reason: z
          .string()
          .min(1)
          .describe(
            "Why, in one sentence; goes in the commit and the journal.",
          ),
        session: sessionField,
        idempotencyKey: idempotencyField,
      },
    },
    async (input) =>
      run(() =>
        withIdempotency(
          "criteria_from_notes",
          input.idempotencyKey,
          input,
          async (argsHash) => {
            let written: string[] = [];
            let alreadyHadField: string[] = [];
            let skipped: Array<{ node: string; reason: string }> = [];
            const result = await guardedWrite(
              { task: input.task },
              "criteria_from_notes",
              (state) => {
                const applied = migrateCriteriaFromNotes(state, {
                  task: input.task,
                  reason: input.reason,
                  session: input.session,
                });
                written = applied.written;
                alreadyHadField = applied.alreadyHadField;
                skipped = applied.skipped;
                return applied.event;
              },
            );
            return afterWrite(
              result,
              { written, alreadyHadField, skipped },
              input.session,
              idempotencyFor(
                "criteria_from_notes",
                input.idempotencyKey,
                argsHash,
              ),
            );
          },
        ),
      ),
  );

  server.registerTool(
    "node_update",
    {
      title: "Update a node",
      description:
        "Changes one node's stage, hold, start, outcome, title, note, dependencies, " +
        "repository, budget or document paths and commits the state file. A node " +
        "moved to `done` gains today's date, and is refused while a parked decision " +
        "is open on it, naming it. Refused, with nothing committed, when the result " +
        "would violate an invariant. To move a linked document: name its new path in " +
        "`docsOnMerge` under your open execute task, then move the file in that " +
        "task's pull request. " +
        WARNINGS_NOTE,
      inputSchema: {
        nodeId,
        reason: z
          .string()
          .min(1)
          .describe(
            "Why, in one sentence; goes in the commit and the journal.",
          ),
        stage: z.enum(STAGES).optional(),
        hold: holdSchema
          .nullable()
          .optional()
          .describe("A hold to set, or null to lift it."),
        start: z.enum(["auto", "approve"]).optional(),
        nextStep: z
          .enum(["execute", "break down"])
          .optional()
          .describe(
            "Which step a `specified` node offers next, `execute` or `break down`. Not part of the node's scope.",
          ),
        outcome: z.string().min(1).optional(),
        title: z.string().min(1).optional(),
        repository: z
          .string()
          .regex(/^[\w.-]+\/[\w.-]+$/, "owner/name")
          .nullable()
          .optional()
          .describe(
            "The repository the node's work is claimed from and its pull request " +
              "opened in, owner/name, or null for the project's coordinating " +
              "repository. Counts as the node's scope, like its title, outcome, " +
              "parent, dependencies and documents.",
          ),
        fence: z
          .string()
          .regex(FENCE_NAME)
          .nullable()
          .optional()
          .describe(
            "The fence this node's work is checked against, by name, or null " +
              "to clear it. Counts as the node's scope. Refused, naming the " +
              "task, while an open execute task stands on this node: the " +
              "fence is not the worker's to widen.",
          ),
        acceptanceCheck: nodeSchema.shape.acceptanceCheck.describe(
          "The node's acceptance check — paths and a command — or null to " +
            "clear it. Counts as the node's scope. Refused, naming the task, " +
            "while an open execute or verify task stands on this node: the " +
            "oracle is not the worker's or the reviewer's to edit. Refused, " +
            "naming the path and the fence entry, unless every path is " +
            "provably disjoint from the node's fence.",
        ),
        criteria: nodeSchema.shape.criteria
          .nullable()
          .optional()
          .describe(
            "The node's criteria, by id and text, or null to clear them. " +
              "Counts as the node's scope, like title and outcome.",
          ),
        complexity: levelInputSchema
          .optional()
          .describe(
            "The node's complexity, by level (1 to 5) and basis. Refused " +
              "under a task while the node's stage is past identified, " +
              "planned or specified, naming the stage; the owner's own " +
              "write (ownerInstruction, no task) is never refused. Not " +
              "part of the node's scope.",
          ),
        value: levelInputSchema
          .optional()
          .describe(
            "The node's delivered value, by level (1 to 5) and basis. " +
              "Written only by the owner — ownerInstruction, with no " +
              "task — and only while the node is verifying or done; a " +
              "session's write under a task is refused, naming who may " +
              "write it. Not part of the node's scope.",
          ),
        questions: nodeSchema.shape.questions
          .nullable()
          .optional()
          .describe(
            "The node's questions, 1 to 10 strings, or null to clear " +
              "them. Counts as the node's scope. Refused, naming the " +
              "task, while an open execute or verify task stands on " +
              "this node: the questions are no more the worker's or " +
              "the reviewer's to edit than the oracle is.",
          ),
        tools: nodeSchema.shape.tools.describe(
          "The node's custom tools, by the three points (beforeClose, " +
            "atVerify, afterMerge), or null to clear them. Counts as the " +
            "node's scope. Refused, naming the task, while an open execute " +
            "or verify task stands on this node: the tool a node is judged " +
            "by is neither the worker's nor the reviewer's to change.",
        ),
        note: z.string().nullable().optional(),
        after: z
          .array(nodeId)
          .optional()
          .describe("The full list of nodes this one waits for."),
        budget: nodeSchema.shape.budget
          .nullable()
          .optional()
          .describe(
            "The run's stop condition, or null to clear it. Refused with a budgeted ancestor or descendant, naming it. Not part of the node's scope.",
          ),
        docs: z
          .object({
            plan: z.string().min(1).nullable().optional(),
            spec: z.string().min(1).nullable().optional(),
          })
          .optional()
          .describe(
            "The node's plan and specification documents, changed now: each a path or null. A path must already be a file on the default branch. To move a file, use docsOnMerge.",
          ),
        docsOnMerge: z
          .object({
            plan: z.string().min(1).optional(),
            spec: z.string().min(1).optional(),
          })
          .optional()
          .describe(
            "The path a document will have once your task's pull request merges. The node's path is cleared now, so the pull request may move the file, and the new path is set when your task's node is done. Needs `task`, your open execute task. Not for your task's own node: that changes its scope.",
          ),
        mergeRule: z
          .enum(["on-green", "owner-approves"])
          .nullable()
          .optional()
          .describe(
            "Raises or clears the node's own merge rule, past the project's setting. A session under a task may only raise it to owner-approves; lowering it to on-green, or clearing it, needs the owner's instruction or the view. Not part of the node's scope.",
          ),
        estimateMinutes: nodeSchema.shape.estimateMinutes
          .nullable()
          .describe(
            "The execute step's own estimate, in whole minutes, 1 to 1440, or null to clear it. Advisory, like budget and mergeRule: not part of the node's scope.",
          ),
        ...authorityFields,
        session: sessionField,
        idempotencyKey: idempotencyField,
      },
    },
    async (input) =>
      run(() =>
        withIdempotency(
          "node_update",
          input.idempotencyKey,
          input,
          async (argsHash) => {
            const mergeRuleSetting = await readMergeRuleSettingAt(
              await store().headSha(),
            );
            let changes: string[] = [];
            let merged: string[] = [];
            let mergeCommits: Array<{ ref: string; sha: string }> = [];
            let leftOut: Array<{ ref: string; replacedBy: string }> = [];
            let finishedRule: MergeRule | undefined;
            let mergedNode: Node | undefined;
            let mergedState: State | undefined;
            const paths = [input.docs?.plan, input.docs?.spec].filter(
              (p): p is string => typeof p === "string",
            );
            if (paths.length > 0) {
              // A path set now must be a file now, or the default branch
              // would fail its check on the next commit.
              const sha = await store().headSha();
              for (const path of paths) {
                if (!(await store().fileExistsAt(sha, path))) {
                  return toolError(
                    `refused: ${path} is not a file on the default branch at ${sha}. Nothing was committed. To move a document, name its new path in docsOnMerge and move the file in your task's pull request.`,
                  );
                }
              }
            }
            // Done needs the node's pull requests merged. The merge runs as
            // `write`'s step: only after the close has trialled clean
            // against the invariants, and only once even if the branch
            // moves and the write retries (P4-N073).
            const step =
              input.stage === "done"
                ? async (state: State): Promise<void> => {
                    await requirePendingDocs(
                      store(),
                      pullRequests,
                      state,
                      input.nodeId,
                    );
                    const ensured = await ensureMerged(
                      pullRequests,
                      mergeSetOf(state, input.nodeId),
                      undefined,
                      expectedHeads(state, input.nodeId),
                      supersededPullRequestsOf(state, input.nodeId),
                    );
                    merged = ensured.merged;
                    mergeCommits = ensured.mergeCommits;
                    leftOut = ensured.leftOut;
                  }
                : undefined;
            let result: WriteResult;
            try {
              result = await guardedWrite(
                input,
                `${input.nodeId}: ${input.reason}`,
                (state) => {
                  const applied = updateNode(
                    state,
                    input,
                    today(now),
                    timestamp(now),
                    mergeRuleSetting,
                  );
                  changes = applied.changes;
                  if (input.stage === "done") {
                    const n = state.nodes.find((x) => x.id === input.nodeId)!;
                    finishedRule = effectiveMergeRule(n, mergeRuleSetting);
                    mergedNode = n;
                    mergedState = state;
                  }
                  return applied.event;
                },
                step,
              );
            } catch (err) {
              if (err instanceof WriteRefusedError && merged.length > 0) {
                throw new WriteRefusedError(err.findings, merged);
              }
              if (err instanceof NotMergeableError) {
                await appendMergeRefusalLine(
                  store(),
                  err,
                  {
                    node: input.nodeId,
                    task: input.task ?? null,
                    session: input.session ?? null,
                  },
                  now(),
                );
              }
              throw err;
            }
            if (mergeCommits.length > 0) {
              await appendMergeWatchLines(
                store(),
                mergeCommits,
                input.nodeId,
                input.task ?? null,
                input.session ?? null,
                now(),
              );
              await checkPullRequestWatches(
                input.nodeId,
                "pull request merged",
              );
              if (mergedNode !== undefined && mergedState !== undefined) {
                await dispatchAfterMergeToolsFor(
                  mergedState,
                  mergedNode,
                  mergeCommits,
                  input.task ?? null,
                );
              }
            }
            if (finishedRule === "owner-approves" && input.ownerInstruction) {
              await appendMergeRuleFinishedLine(
                store(),
                input.nodeId,
                "owner-approves",
                "instruction",
                now(),
              );
            }
            return afterWrite(
              result,
              {
                nodeId: input.nodeId,
                changes,
                ...(merged.length > 0 ? { merged } : {}),
                ...(leftOut.length > 0 ? { leftOut } : {}),
              },
              input.session,
              idempotencyFor("node_update", input.idempotencyKey, argsHash),
            );
          },
        ),
      ),
  );

  /** For a `verify` step's check node: its verified parent's pull
   * requests, read in full through the App (P2-N087) — the
   * description, the head commit, whether each is open and mergeable,
   * and each check run's name and conclusion, so a reviewer's own
   * scheduled task need not reach the pull request's repository
   * itself. `undefined` when the node is not a check node (nothing to
   * verify) or the caller did not ask for it. */
  const verificationPullRequests = async (
    state: State,
    node: Node,
    include: boolean,
  ): Promise<PullRequestDetailsAnswer | undefined> => {
    if (!include || node.kind !== "check" || node.parent === null) {
      return undefined;
    }
    const refs = pullRequestsOf(state, node.parent);
    if (refs.length === 0) return { readable: [], unreadable: [] };
    // A failure to read GitHub never fails the claim (P2-N087,
    // criterion 4): naming every ref unreadable, with why, is as far
    // as a configuration problem or a network failure goes.
    try {
      return await pullRequestDetails().describe(refs);
    } catch (err) {
      const reason = describeError(err);
      return { readable: [], unreadable: refs.map((ref) => ({ ref, reason })) };
    }
  };

  /** The verified node's pull requests as preview-run entries, entry
   * for entry — shared by a `verify` claim (`dispatch: false`, never
   * calling `workflow_dispatch`, P2-N194 criterion 7) and
   * `preview_reserve` (`dispatch: true`, this is its own dispatch,
   * P2-N194 criterion 3). Eligibility (owner/repo match, a pull
   * request already known merged or closed) and the nested reading
   * (P2-N127) are the same either way.
   *
   * `verification` is the same read `brief()` makes of the verified
   * node's pull requests (P2-N087) — passed in rather than read again,
   * so a pull request already known merged or closed (criterion 3) is
   * never dispatched, and one this call could not read is dispatched
   * anyway, its reason already named in the claim's own `pullRequests`
   * field (criterion 3, "says it could not check"). */
  const previewRunEntries = async (
    deploy: PreviewDeploy,
    refs: readonly string[],
    verification: PullRequestDetailsAnswer | undefined,
    dispatch: boolean,
  ): Promise<Record<string, unknown>[]> => {
    const runs: Record<string, unknown>[] = [];
    for (const ref of refs) {
      const pr = parsePullRequestRef(ref);
      const runsUrl = `https://github.com/${deploy.owner}/${deploy.repo}/actions/workflows/${deploy.workflowFile}`;
      const manualDispatch =
        `dispatch it by hand: the Actions tab's "Run workflow" on ${runsUrl}, ` +
        `or \`gh workflow run ${deploy.workflowFile} -R ${deploy.owner}/${deploy.repo}` +
        `${pr ? ` -f pull_request_number=${pr.number}` : ""}\`.`;
      if (!pr) {
        runs.push({
          pullRequest: ref,
          error: `${ref} is not owner/repo#number`,
          manualDispatch,
        });
        continue;
      }
      // Criterion 2 (P2-N074): a pull request of the verified node can
      // be in a repository other than the one `PREVIEW_DEPLOYS`
      // configured for it (P2-N099, fault B) — `deploy` names only one
      // repository's workflow and endpoint, and this pull request's
      // number means nothing there. Named as not previewed; nothing is
      // dispatched.
      if (pr.owner !== deploy.owner || pr.repo !== deploy.repo) {
        runs.push({
          pullRequest: ref,
          previewed: false,
          error:
            `${ref} is not in the previewed repository ` +
            `${deploy.owner}/${deploy.repo}; not previewed.`,
        });
        continue;
      }
      // Criterion 3 (P2-N074): skip a pull request already known
      // (from `verification`, read once above) to be merged or closed
      // — a preview only ever deploys an open pull request, and
      // dispatching one would only fail at the workflow's own gate. A
      // pull request this could not read is dispatched anyway; its
      // reason is in this claim's own `pullRequests.unreadable`
      // (P2-N087).
      const known = verification?.readable.find((d) => d.ref === ref);
      if (known !== undefined && !known.open) {
        runs.push({
          pullRequest: ref,
          error: `${ref} is not open (merged or closed); a preview deploys an open pull request.`,
        });
        continue;
      }
      let entry: Record<string, unknown>;
      if (!dispatch) {
        entry = {
          pullRequest: ref,
          endpoint: deploy.endpoint,
          workflow: `${deploy.owner}/${deploy.repo} ${deploy.workflowFile}`,
          runsUrl,
        };
      } else {
        try {
          await previewDispatch().dispatch({
            owner: deploy.owner,
            repo: deploy.repo,
            workflowFile: deploy.workflowFile,
            pullRequestNumber: pr.number,
          });
          entry = {
            pullRequest: ref,
            endpoint: deploy.endpoint,
            workflow: `${deploy.owner}/${deploy.repo} ${deploy.workflowFile}`,
            dispatched: true,
            runsUrl,
            note:
              "workflow_dispatch answers no run identifier; the run takes a " +
              "moment to appear in the list at runsUrl. The service does not poll for it.",
          };
        } catch (err) {
          entry = {
            pullRequest: ref,
            endpoint: deploy.endpoint,
            workflow: `${deploy.owner}/${deploy.repo} ${deploy.workflowFile}`,
            dispatched: false,
            error: describeError(err),
            manualDispatch,
          };
        }
      }
      // Criterion 8 of P2-N127: a reading nested in this entry — only
      // when a reading is configured for this repository (criterion 9
      // of P2-N127: otherwise this entry, and this whole claim,
      // answers exactly as before that node) — bounded by
      // `ANSWER_BUDGETS.claimReading` and never a named call (that is
      // `preview_read`'s alone). A reading that throws is never let
      // fail the claim, and runs the same whether this call dispatches
      // or not (P2-N194 criterion 7: "whichever of the two lands
      // second leaves the other's fields as they were").
      if (deploy.tokenSecret && deploy.projectPath) {
        try {
          const expectedCommit = known?.mergeCommitSha ?? null;
          const reading = await readPreview(
            {
              endpoint: deploy.endpoint,
              projectPath: deploy.projectPath,
              tokenSecret: deploy.tokenSecret,
            },
            expectedCommit,
            ref,
            previewReadRuntime(),
          );
          entry.reading = boundReading(
            reading,
            ANSWER_BUDGETS.claimReading.bytes!,
          );
        } catch (err) {
          entry.reading = { reason: describeError(err) };
        }
      }
      runs.push(entry);
    }
    return runs;
  };

  /** For a `verify` step's claim only (P2-N074, criterion 3; P2-N194,
   * criterion 7: never `task_next`'s preview, and never dispatching —
   * that is `preview_reserve`'s own job now, D473): when the verified
   * node's repository has a preview configured in `PREVIEW_DEPLOYS`
   * and carries a pull request, answers its preview entries (minus
   * `dispatched` and the `workflow_dispatch` note, both facts about a
   * dispatch that no longer happens here) alongside `previewReservation`
   * — the repository, free or the holder's task, node, session and
   * since, the commit this was read at (F2), and `preview_reserve` as
   * what takes the stack. A deployment with no preview configured for
   * that repository answers exactly as it did before P2-N074
   * (criterion 6: `undefined`, so the caller adds no `preview` field
   * at all). A misconfigured `PREVIEW_DEPLOYS` is named in the result
   * instead of thrown: the claim has already committed, and never
   * fails for this (criterion 7 of P2-N074).
   *
   * `previewReserved` and `previewReleased` are the same journal read
   * the caller already made at `readAt` (`preRead.sha`, before this
   * claim's own commit, F2) for `fired` and `firedSession` — read
   * once, never again here. */
  const previewForVerify = async (
    state: State,
    node: Node,
    verification: PullRequestDetailsAnswer | undefined,
    previewReserved: readonly PreviewReservedLine[],
    previewReleased: readonly PreviewReleasedLine[],
    readAt: string,
  ): Promise<Record<string, unknown> | undefined> => {
    const resolution = resolvePreviewTarget(state, node);
    if (resolution.kind === "none") return undefined;
    if (resolution.kind === "misconfigured") {
      return {
        preview: {
          error: `preview not checked: ${resolution.error}`,
        },
      };
    }
    if (resolution.kind === "no-deploy") return undefined;
    const { repository, refs, deploy } = resolution.target;
    const runs = await previewRunEntries(deploy, refs, verification, false);
    const openTaskIds = new Set(
      state.tasks.filter((t) => t.status === "open").map((t) => t.id),
    );
    const holder = activePreviewReservation(
      previewReserved,
      previewReleased,
      repository,
      openTaskIds,
    );
    return {
      preview: runs,
      previewReservation: {
        repository,
        commit: readAt,
        note: "preview_reserve takes this stack, and releases it.",
        ...(holder === null
          ? { free: true }
          : {
              free: false,
              task: holder.task,
              node: holder.node,
              session: holder.session,
              since: holder.ts,
            }),
      },
    };
  };

  /** The verified node's `atVerify` tools, started at a `verify` claim
   * (P6-N007, child A3, criteria 1 to 3): one dispatch per effective
   * tool and pull request, through A2's own module (`ensureToolRun`)
   * — no new dispatch or lookup code is added — the subject commit
   * being that pull request's head commit, read the same way the
   * `verify` close reads it below (`pullRequests().get`), so the two
   * never disagree on the identifier a retried call must find.
   * `undefined` when the verified node's effective `atVerify` list is
   * empty (criterion 7: no GitHub call) or it carries no pull request
   * yet. A tool that cannot be started is named in the answer with
   * what was required and what was found (criterion 8, RU-013); the
   * claim itself is never refused for it. */
  const toolRunsForVerify = async (
    state: State,
    node: Node,
    taskId: string,
  ): Promise<{ toolRuns: Record<string, unknown>[] } | undefined> => {
    if (node.kind !== "check" || node.parent === null) return undefined;
    const verified = state.nodes.find((n) => n.id === node.parent);
    if (!verified) return undefined;
    const settings = await toolsSettings();
    const workflows = effectiveTools(verified, "atVerify", settings);
    if (workflows.length === 0) return undefined;
    const refs = pullRequestsOf(state, verified.id);
    if (refs.length === 0) return undefined;
    const repo = repositoryOf(verified, state);
    const [toolOwner, toolRepoName] = repo.split("/") as [string, string];
    const { owner: projectOwner, repo: projectRepo } = requireProject();
    let defaultBranch: string;
    try {
      defaultBranch = await pullRequests().defaultBranch(repo);
    } catch (err) {
      return {
        toolRuns: workflows.map((workflow) => ({
          workflow,
          dispatched: false,
          error: `could not read ${repo}'s default branch to dispatch ${workflow}: ${describeError(err)}`,
        })),
      };
    }
    const resolvedToolFence = verified.fence
      ? resolveFence(state, verified.fence)
      : null;
    const toolRunClient = toolRun(toolOwner, toolRepoName);
    const toolRunDeps = {
      dispatch: toolRunClient,
      read: toolRunClient,
      readJournal: async () => store().readJournalAt(await store().headSha()),
      appendJournalLine: (message: string, buildLine: () => string) =>
        store().appendJournalLine(message, buildLine),
      now,
    };
    const entries: Record<string, unknown>[] = [];
    for (const ref of refs) {
      let subjectCommit: string;
      try {
        subjectCommit = (await pullRequests().get(ref)).headSha;
      } catch (err) {
        for (const workflow of workflows) {
          entries.push({
            workflow,
            pullRequest: ref,
            dispatched: false,
            error: `could not read ${ref}'s head commit: ${describeError(err)}`,
          });
        }
        continue;
      }
      const parsedPr = parsePullRequestRef(ref);
      for (const workflow of workflows) {
        const runsUrl = `https://github.com/${toolOwner}/${toolRepoName}/actions/workflows/${workflow}`;
        try {
          await ensureToolRun(toolRunDeps, {
            owner: toolOwner,
            repo: toolRepoName,
            workflowFile: workflow,
            node: verified.id,
            task: taskId,
            point: "atVerify",
            subjectCommit,
            dispatchedRef: defaultBranch,
            attributes: {
              project: `${projectOwner}/${projectRepo}`,
              node: verified.id,
              title: verified.title,
              stage: verified.stage,
              repository: repo,
              task: taskId,
              step: "verify",
              pullRequest: ref,
              pullRequestNumber: parsedPr?.number ?? null,
              fence: resolvedToolFence
                ? {
                    name: verified.fence!,
                    include: resolvedToolFence.include,
                    exclude: resolvedToolFence.exclude,
                  }
                : null,
              acceptanceCheck: verified.acceptanceCheck
                ? { paths: verified.acceptanceCheck.paths }
                : null,
            },
          });
          entries.push({
            workflow,
            pullRequest: ref,
            dispatchedRef: defaultBranch,
            dispatched: true,
            runsUrl,
          });
        } catch (err) {
          entries.push({
            workflow,
            pullRequest: ref,
            dispatchedRef: defaultBranch,
            dispatched: false,
            error: `could not start or read ${verified.id}'s verification tool ${workflow}: ${describeError(err)}`,
            runsUrl,
          });
        }
      }
    }
    return { toolRuns: entries };
  };

  /** `task_next`'s `firedFor` (P2-N122, design 1): the node and step a
   * `fired-session` line named for the caller's own session, matched
   * by `matchFiredFor`. `offered` when that pair is in `found`, the
   * candidates already filtered by the call's `role` and `repository`
   * (criterion 5); `claimed` when `offerOn` answers `open-task`;
   * `not-offered` otherwise, `detail` then being `describeUnavailable`'s
   * sentence, or a sentence naming the role or repository that
   * filtered the node, or the step it offers instead (F5). */
  function firedForAnswer(
    state: State,
    found: Candidate[],
    match: FiredSessionLine,
    role?: string,
    repository?: string,
  ): {
    node: string;
    step: string;
    firedAt: string;
    status: string;
    detail?: string;
  } {
    const base = { node: match.node, step: match.step, firedAt: match.ts };
    if (found.some((c) => c.node.id === match.node && c.step === match.step)) {
      return { ...base, status: "offered" };
    }
    const node = state.nodes.find((n) => n.id === match.node);
    if (node === undefined) {
      return {
        ...base,
        status: "not-offered",
        detail: `${match.node} no longer exists`,
      };
    }
    const offer = offerOn(node, state);
    if (!offer.offered) {
      return {
        ...base,
        status: offer.why.reason === "open-task" ? "claimed" : "not-offered",
        detail: describeUnavailable(offer.why),
      };
    }
    const firstStep = offer.steps[0]!;
    if (firstStep !== match.step) {
      return {
        ...base,
        status: "not-offered",
        detail: `${match.node} offers ${firstStep}, not ${match.step}`,
      };
    }
    const stepRole = STEP_ROLES[firstStep];
    if (role !== undefined && stepRole !== role) {
      return {
        ...base,
        status: "not-offered",
        detail: `${match.node}'s step is ${stepRole}'s, not ${role}'s`,
      };
    }
    const stepRepository = repositoryForStep(node, firstStep, state);
    if (repository !== undefined && stepRepository !== repository) {
      return {
        ...base,
        status: "not-offered",
        detail: `${match.node}'s repository is ${stepRepository}, not ${repository}`,
      };
    }
    // Unreachable while `found` is built the same way `offerOn` and
    // `repositoryForStep` answer here: every mismatch above is caught
    // first, so a pair that fails none of them is already in `found`.
    return { ...base, status: "offered" };
  }

  /** What a session needs to start on a node: the node in full, its
   * step and role, its documents, its ancestors, the tasks that ran on
   * it, and the decisions it reads first.
   *
   * `outerFields` is whatever the caller wraps this brief in — for
   * `task_next`, `ref`, `sha`, `fetchedAt`, `staleClosed`, `candidates`
   * and `firedFor` when the call matched one; for `task_open`, the
   * write wrapper's `committed`, `branch`, `sha`, `parentSha`,
   * `warnings`, `taskId` and `moved` (F6). It is never returned — the
   * caller already carries those fields — but it counts toward the
   * claim's envelope budget, since that budget bounds the whole answer
   * less the claimed node's record, not just what this function
   * returns. */
  /** The `rework` answer for an `execute` step re-offered after a
   * round that stopped for the owner (P2-N295): `null` when
   * `roundsToContinue` finds none — a first `execute` step, or every
   * earlier round already superseded. `checkNode` and `failed` are
   * `null` here; nothing failed a verification, the owner answered.
   * The commit to branch from is the round's own recorded `ref` where
   * it is a full sha, and otherwise that pull request's `headSha`,
   * read once through the App — never for an entry whose `ref` is
   * already recorded. A refused read answers `head: null` and adds a
   * sentence to the note naming that pull request, without failing the
   * claim. */
  async function reworkFromStoppedRound(
    state: State,
    nodeId: string,
  ): Promise<Record<string, unknown> | null> {
    const continuation = roundsToContinue(state, nodeId);
    if (continuation.length === 0) return null;
    const pullRequestsAnswer: Array<{ ref: string; head: string | null }> = [];
    const unreadable: string[] = [];
    for (const entry of continuation) {
      if (entry.ref !== null && FULL_SHA.test(entry.ref)) {
        pullRequestsAnswer.push({ ref: entry.pr, head: entry.ref });
        continue;
      }
      try {
        const head = (await pullRequests().get(entry.pr)).headSha;
        pullRequestsAnswer.push({ ref: entry.pr, head });
      } catch {
        pullRequestsAnswer.push({ ref: entry.pr, head: null });
        unreadable.push(entry.pr);
      }
    }
    const unreadableNote = unreadable
      .map(
        (ref) =>
          ` The head of \`${ref}\` was not readable through the App; read it from the pull request yourself before you branch.`,
      )
      .join("");
    return {
      checkNode: null,
      failed: null,
      pullRequests: pullRequestsAnswer,
      note:
        "A round on this node stopped for the owner and left a pull request open. For each pull request above, branch from its head onto a branch named for this task, base the default branch, and name that pull request in the new one's description; the service marks the one you branched from superseded and closes it when you close this task. No verification failed: the owner's answer is in the decisions above." +
        unreadableNote,
    };
  }

  async function brief(
    state: State,
    node: Node,
    step: string,
    steps: string[],
    role: string,
    sha: string,
    includePullRequests = false,
    precomputedVerification?: PullRequestDetailsAnswer,
    outerFields: Record<string, unknown> = {},
    mergeRuleSetting?: MergeRule,
    reviewSettings: ReviewSettings = DEFAULT_REVIEW_SETTINGS,
  ): Promise<Record<string, unknown>> {
    const classes = classifyAll(state);
    const byId = new Map(state.nodes.map((n) => [n.id, n]));
    // An execute step on a node under verification is the rework of
    // a failed verification: what failed is the first thing to read.
    const failed =
      step === "execute" && node.stage === "verifying"
        ? failedCheckNode(node, childrenOf(state))
        : undefined;
    // An execute step re-offered after a round that stopped for the
    // owner (P2-N295) takes the same rework rule, in the same field,
    // reading no further once a failed verification already claims it.
    const reworkContinuation =
      failed === undefined && step === "execute"
        ? await reworkFromStoppedRound(state, node.id)
        : null;
    const verification =
      precomputedVerification ??
      (await verificationPullRequests(state, node, includePullRequests));
    // P6-N009, child A1: on, a `verify` claim carries the diff and the
    // node's documents instead of the worker's own account. Off, as
    // shipped (criterion 2), `withholding` is `undefined` and nothing
    // below it changes a single field of P2-N087's answer.
    const withholding =
      step === "verify"
        ? await applyWithholding(state, node, verification, reviewSettings, sha)
        : undefined;
    // P6-N069, criterion 4: on, a blind verify claim withholds the
    // verified node's own worker-raised decisions the same way A1
    // withholds its tasks' summaries (`withholding.extraTasks` above)
    // — read from the journal lazily, only for a blind claim, and
    // never failing the claim itself (criterion 15).
    let workerRaisedDecisions: Map<string, DecisionWithholding> | undefined;
    let journalUnreadable: string | undefined;
    if (withholding !== undefined && node.parent !== null) {
      const journal = await readJournalSafely(sha);
      journalUnreadable = journal.error;
      workerRaisedDecisions = new Map(
        classifyDecisionsOfNode(state, journal.text, node.parent),
      );
    }
    // The claim's envelope (P2-N081 §2-3): everything below but `node`
    // is leaned, then reduced in a stated order only as far as the
    // answer budget still requires (never the node's own record).
    const fixedFields = {
      step,
      steps,
      role,
      rework: failed
        ? {
            checkNode: failed.id,
            failed: failed.hold!.reason,
            pullRequests: pullRequestsOf(state, node.id).map((ref) => ({
              ref,
              head: expectedHeads(state, node.id).get(ref)?.sha ?? null,
            })),
            note: "This is the rework of a failed verification. For each pull request above, branch from its head onto a branch named for this task, base the default branch, and name that pull request and what failed in the new one's description; the service marks the one you branched from superseded and closes it. Then close this task: the check node gets a new round.",
          }
        : reworkContinuation,
      ancestors: ancestorsOf(node, byId)
        .reverse()
        .map((a) => ({ id: a.id, title: a.title, stage: a.stage })),
      documents: {
        plan: node.docs.plan
          ? `https://github.com/${state.project}/blob/${sha}/${node.docs.plan}`
          : null,
        spec: node.docs.spec
          ? `https://github.com/${state.project}/blob/${sha}/${node.docs.spec}`
          : null,
      },
      // The claim's answer, for `execute` and `verify` only (P6-N008,
      // criterion 10): the effective rule, so a claim never has to
      // read the setting itself to know whether its own done move and
      // merge will wait on the owner. A verify step claims the check
      // node, which never carries its own `mergeRule` (only a work
      // node does): the rule that governs its close is the verified
      // node's, its parent's.
      ...(step === "execute" || step === "verify"
        ? {
            mergeRule: effectiveMergeRule(
              step === "verify" && node.kind === "check" && node.parent
                ? (byId.get(node.parent) ?? node)
                : node,
              mergeRuleSetting,
            ),
          }
        : {}),
      ...(verification
        ? { pullRequests: withholding?.pullRequests ?? verification }
        : {}),
      // `criteria` is child A1's own addition (specification, criterion
      // 5): never present off (criterion 2), and bounded by its own cap
      // alone, never P2-N081's envelope budget (criterion 9) — it is
      // read here, in `fixedFields`, which the envelope's own reduction
      // (`buildEnvelope` below) never touches.
      ...(withholding?.criteria ? { criteria: withholding.criteria } : {}),
      // Criterion 15: a failed journal read never fails the claim —
      // named here, and every decision it would have classified
      // withholds fail closed instead (criterion 3).
      ...(journalUnreadable !== undefined ? { journalUnreadable } : {}),
      // The higher review (P6-N009, child A2, criteria 8 and 9): a
      // check node of a parent with work children, derived here as it
      // is at the fire (`src/fire/decide.ts`'s own `isHigherReview`),
      // carrying no field of its own. Its claim answers the parent's
      // `questions`; where the parent carries none, `questions` is
      // null and the existing `documents.spec` above already names
      // it — the check node's own `docs` is a copy of the parent's,
      // taken when it was added (`enterVerifying`).
      ...(step === "verify" &&
      node.kind === "check" &&
      isHigherReview(node, state)
        ? {
            higherReview: true,
            questions:
              (node.parent ? byId.get(node.parent)?.questions : undefined) ??
              null,
          }
        : {}),
    };
    return {
      node: {
        ...node,
        class: classes.get(node.id),
        classLabel: NODE_CLASS_LABELS[classes.get(node.id)!],
        // The node's own record is never reduced (D137, P2-N081): the
        // fence's resolved `include`, `exclude` and `roles` go beside
        // its name, not counted against the envelope's budget (P6-N005,
        // child A2, criterion 16).
        ...(node.fence
          ? { fenceResolved: resolveFencePure(state, node.fence) }
          : {}),
      },
      ...fixedFields,
      ...buildEnvelope(
        state,
        node.id,
        fixedFields,
        undefined,
        outerFields,
        withholding?.extraTasks ?? [],
        workerRaisedDecisions,
      ),
    };
  }

  server.registerTool(
    "task_next",
    {
      title: "The next task",
      description:
        "Answers the first node in tree order that offers a step, for a role when " +
        "given (planner, implementer, reviewer): the node in full, its step, its " +
        "documents at the commit, its ancestors, the tasks that ran on it and the " +
        "decisions to read first. Everything but the node's own record is the " +
        "claim's envelope (P2-N081): the five highest task identifiers and a count " +
        "of the rest, the ancestors' decisions leaned, and every standing decision " +
        "by identifier, leaned — reduced further, never dropping a precedent, only " +
        "as far as its 24 KB budget requires, with `shortened` then saying what was " +
        "cut and how to read it in full. Closes tasks open past the time limit as " +
        "stale first, in one commit. The claim is `task_open`.",
      inputSchema: {
        role: z.enum(["planner", "implementer", "reviewer"]).optional(),
        repository: z
          .string()
          .regex(/^[\w.-]+\/[\w.-]+$/, "owner/name")
          .optional()
          .describe(
            "The repository this session is working in: answers only the candidates whose node resolves to it. Default: every repository.",
          ),
        session: sessionField,
      },
    },
    async (input) =>
      run(async () => {
        let read = await store().read();
        if (read.state === null) {
          return toolError(
            `orchestration/state.json at ${read.sha} does not validate:\n${findingsText(read.findings)}`,
          );
        }
        // The deadline rule (P2-N271) needs the settings and the
        // journal *before* it can tell whether any task is past its
        // deadline — unlike the plain 24-hour cap this replaces, which
        // read neither. Both are read once, here, only when there is
        // an open task to weigh or the caller's own session parses a
        // body `firedFor` could match against; the same journal text
        // then serves `firedFor` below too, so this is one read for
        // two readers, never two (specification §7).
        let staleClosed: string[] = [];
        const sessionParses =
          input.session !== undefined && sessionBody(input.session) !== null;
        const hasOpenTask = read.state.tasks.some((t) => t.status === "open");
        let journalText: string | null = null;
        if (hasOpenTask || sessionParses) {
          const settings = parseTaskLivenessSettings(
            await store().readSettingsAt(read.sha),
          );
          journalText = await store().readJournalAt(read.sha);
          const lastWriteByTask = lastStateWriteTimestampsByTask(journalText);

          if (
            staleTasks(read.state, now(), lastWriteByTask, settings).length > 0
          ) {
            const staleResult = await store().write(
              "stale tasks closed by task_next",
              (state) => {
                staleClosed = closeStale(
                  state,
                  now(),
                  timestamp(now),
                  lastWriteByTask,
                  settings,
                );
                return {
                  task: null,
                  node: null,
                  session: input.session ?? null,
                  note: `task_next closed ${staleClosed.join(", ")} as stale`,
                };
              },
            );
            // A stale close can itself make a step newly offered (the
            // node's open task is gone), so it gets the same fire check
            // every other write does, and the same watch check: a
            // `task` watch narrowed to `stale` matches it too. Queued,
            // never run in this request (node P2-N276, specification
            // §3): the queued run covers all four checks for this sha,
            // a superset of today's two. With no queue configured, or a
            // failed send, the fallback runs exactly the same two,
            // directly and with no budget — today's code, unchanged.
            const staleEntry = {
              sha: staleResult.sha,
              parentSha: staleResult.parentSha,
              session: input.session ?? null,
            };
            if (!(await sendChecksMessage(staleEntry))) {
              await postCommitChecks.runNow(["fire", "watch"], staleEntry);
            }
            read = await store().read();
            if (read.state === null) {
              return toolError(
                `orchestration/state.json at ${read.sha} does not validate:\n${findingsText(read.findings)}`,
              );
            }
          }
        }
        const state = read.state;
        const found = candidates(state, input.role, input.repository);

        // `firedFor` (P2-N122): the journal text read above, read at
        // most once per call — only when the caller's own session
        // parses a body to match against (criterion 7).
        let firedFor:
          | {
              node: string;
              step: string;
              firedAt: string;
              status: string;
              detail?: string;
            }
          | undefined;
        if (sessionParses && journalText !== null) {
          const match = matchFiredFor(
            parseJournal(journalText).firedSession,
            input.session,
            now(),
          );
          if (match !== null) {
            firedFor = firedForAnswer(
              state,
              found,
              match,
              input.role,
              input.repository,
            );
          }
        }
        // The fired node and step is promoted ahead of tree order
        // while it is on offer; every other candidate keeps its order
        // (criterion 5).
        let ordered = found;
        if (firedFor !== undefined && firedFor.status === "offered") {
          const idx = found.findIndex(
            (c) => c.node.id === firedFor!.node && c.step === firedFor!.step,
          );
          if (idx > 0) {
            ordered = [
              found[idx]!,
              ...found.slice(0, idx),
              ...found.slice(idx + 1),
            ];
          }
        }
        const first = ordered[0];
        if (first === undefined) {
          return ok({
            ref: read.ref,
            sha: read.sha,
            fetchedAt: read.fetchedAt,
            staleClosed,
            ...(firedFor !== undefined ? { firedFor } : {}),
            next: null,
            candidates: [],
            message: `no node offers a step${input.role ? ` for ${input.role}` : ""}${input.repository ? ` in ${input.repository}` : ""}; what remains waits on the owner, on a dependency or on an open task`,
          });
        }
        const candidateList = ordered.slice(0, 10).map((c) => ({
          id: c.node.id,
          title: c.node.title,
          step: c.step,
          role: c.role,
          rework:
            c.step === "execute" &&
            (c.node.stage === "verifying" ||
              roundsToContinue(state, c.node.id).length > 0),
        }));
        return ok({
          ref: read.ref,
          sha: read.sha,
          fetchedAt: read.fetchedAt,
          staleClosed,
          ...(firedFor !== undefined ? { firedFor } : {}),
          next: await brief(
            state,
            first.node,
            first.step,
            first.steps,
            first.role,
            read.sha,
            false,
            undefined,
            {
              ref: read.ref,
              sha: read.sha,
              fetchedAt: read.fetchedAt,
              staleClosed,
              candidates: candidateList,
              ...(firedFor !== undefined ? { firedFor } : {}),
            },
            await readMergeRuleSettingAt(read.sha),
          ),
          candidates: candidateList,
        });
      }),
  );

  server.registerTool(
    "task_open",
    {
      title: "Open a task: the claim",
      description:
        "Claims a node for a step, with the next task identifier, and commits: one " +
        "conditional commit, so two sessions cannot claim the same node. Refuses a " +
        "node that does not offer the step, naming why. An `execute` step moves the " +
        "node to `executing`. Answers what task_next answers for the node: the " +
        "node's own record whole, and the claim's envelope (P2-N081) — the tasks, " +
        "the ancestors' decisions and the standing decisions, leaned and, under its " +
        "24 KB budget, reduced no further than that budget requires. " +
        WARNINGS_NOTE,
      inputSchema: {
        nodeId,
        step: z.enum(STEPS),
        role: z.string().optional(),
        model: z.string().optional(),
        summary: z
          .string()
          .optional()
          .describe("What the task sets out to do, in at most sixty words."),
        repository: z
          .string()
          .regex(/^[\w.-]+\/[\w.-]+$/, "owner/name")
          .optional()
          .describe(
            "The repository this claim is for: refused when the node resolves to another, naming which.",
          ),
        taken: z
          .enum(TAKEN_VALUES)
          .optional()
          .describe(
            'Which of the three ways took the task. Left out, it is read as "service" from a fired or fired-session journal event for this node and step; without one, the call must name it.',
          ),
        session: sessionField,
        idempotencyKey: idempotencyField,
      },
    },
    async (input) =>
      run(() =>
        withIdempotency(
          "task_open",
          input.idempotencyKey,
          input,
          async (argsHash) => {
            const preRead = await store().read();
            if (preRead.state === null) {
              return toolError(
                `orchestration/state.json at ${preRead.sha} does not validate:\n${findingsText(preRead.findings)}`,
              );
            }
            const { fired, firedSession, previewReserved, previewReleased } =
              parseJournal(await store().readJournalAt(preRead.sha));
            let opened: OpenResult | null = null;
            let after: State | null = null;
            const result = await store().write(
              `${input.nodeId}: task opened`,
              (state, { baseSha }) => {
                opened = openTask(
                  state,
                  input,
                  nextTaskId(state),
                  timestamp(now),
                  baseSha,
                  fired,
                  firedSession,
                );
                after = state;
                return opened.event;
              },
            );
            const done = opened!;
            const state = after!;
            const node = state.nodes.find((n) => n.id === input.nodeId)!;
            const verification =
              input.step === "verify"
                ? await verificationPullRequests(state, node, true)
                : undefined;
            const reviewSettings =
              input.step === "verify"
                ? await readReviewSettingsAt(result.sha)
                : DEFAULT_REVIEW_SETTINGS;
            return afterWrite(
              result,
              {
                taskId: done.task.id,
                moved: done.moved,
                ...(done.verifyRefusalCheck !== undefined
                  ? { verifyRefusalCheck: done.verifyRefusalCheck }
                  : {}),
                ...(await brief(
                  state,
                  node,
                  input.step,
                  [input.step],
                  done.task.role ?? "",
                  result.sha,
                  input.step === "verify",
                  verification,
                  {
                    committed: true,
                    branch: result.branch,
                    sha: result.sha,
                    parentSha: result.parentSha,
                    warnings: result.warnings.map(
                      (f) => `${f.subject ?? "-"}: ${f.message}`,
                    ),
                    taskId: done.task.id,
                    moved: done.moved,
                  },
                  await readMergeRuleSettingAt(result.sha),
                  reviewSettings,
                )),
                ...(input.step === "verify"
                  ? ((await previewForVerify(
                      state,
                      node,
                      verification,
                      previewReserved,
                      previewReleased,
                      preRead.sha,
                    )) ?? {})
                  : {}),
                ...(input.step === "verify"
                  ? ((await toolRunsForVerify(state, node, done.task.id)) ?? {})
                  : {}),
              },
              input.session,
              idempotencyFor("task_open", input.idempotencyKey, argsHash),
            );
          },
        ),
      ),
  );

  server.registerTool(
    "preview_reserve",
    {
      title: "Reserve the preview stack",
      description:
        "Takes the preview stack for the check node whose open `verify` task " +
        "the caller holds (D473, P2-N194): on a free stack, writes " +
        "`preview-reserved` and dispatches the run for each of the verified " +
        "node's pull requests, answering `{ preview, reservation }` — " +
        "`preview` the array a `verify` claim answers today, entry for " +
        "entry, plus `reservation` naming the repository, task, node, pull " +
        "request, session and time taken. A second call from the holder " +
        "re-dispatches and writes no second line. With `release: true` it " +
        "writes `preview-released` and answers `{ released }`, dispatching " +
        "nothing. Refused, nothing written: the call gives no session, or " +
        "the task holding the node records none; the node has no open " +
        "`verify` task, or its task's session is another; another task " +
        "already holds the stack, named with its node, its session and the " +
        "time taken; `release` from a caller that does not hold it, naming " +
        "who does or that the stack is free; or the verified node's " +
        "repository has no preview in `PREVIEW_DEPLOYS`, or that setting is " +
        "malformed, named as `loadPreviewDeploys` names it.",
      inputSchema: {
        node: nodeId.describe(
          "The check node whose open `verify` task the caller holds.",
        ),
        session: sessionField,
        release: z
          .boolean()
          .optional()
          .describe(
            "Releases the stack instead of reserving it: nothing is dispatched.",
          ),
        idempotencyKey: idempotencyField,
      },
    },
    async (input) =>
      run(() =>
        withIdempotency(
          "preview_reserve",
          input.idempotencyKey,
          input,
          async (argsHash) => {
            const read = await store().read();
            if (read.state === null) {
              return toolError(
                `orchestration/state.json at ${read.sha} does not validate:\n${findingsText(read.findings)}`,
              );
            }
            const state = read.state;
            const node = state.nodes.find((n) => n.id === input.node);
            if (!node) {
              return toolError(
                `refused: no node ${input.node}. Nothing was written.`,
              );
            }
            if (!input.session) {
              return toolError(
                "refused: the call gives no session. Nothing was written.",
              );
            }
            const task = state.tasks.find(
              (t) => t.node === input.node && t.status === "open",
            );
            if (!task) {
              return toolError(
                `refused: ${input.node} has no open task. Nothing was written.`,
              );
            }
            if (task.step !== "verify") {
              return toolError(
                `refused: ${input.node}'s open task ${task.id} is a ${task.step} step, not verify. Nothing was written.`,
              );
            }
            if (task.session === null) {
              return toolError(
                `refused: ${task.id} on ${input.node} records no session, so it can never be held. Nothing was written.`,
              );
            }
            if (task.session !== input.session) {
              return toolError(
                `refused: ${task.id} on ${input.node} is held by session ${task.session}, not ${input.session}. Nothing was written.`,
              );
            }

            const resolution = resolvePreviewTarget(state, node);
            if (resolution.kind === "misconfigured") {
              return toolError(
                `refused: PREVIEW_DEPLOYS (${resolution.error}). Nothing was written.`,
              );
            }
            if (resolution.kind !== "ok") {
              return toolError(
                `refused: ${repositoryOf(node, state)} has no preview in PREVIEW_DEPLOYS. Nothing was written.`,
              );
            }
            const { repository, refs, deploy } = resolution.target;

            const openTaskIds = new Set(
              state.tasks.filter((t) => t.status === "open").map((t) => t.id),
            );
            const { previewReserved, previewReleased } = parseJournal(
              await store().readJournalAt(read.sha),
            );
            const holder = activePreviewReservation(
              previewReserved,
              previewReleased,
              repository,
              openTaskIds,
            );

            if (input.release === true) {
              if (holder === null) {
                return toolError(
                  `refused: ${repository}'s preview is already free. Nothing was written.`,
                );
              }
              if (holder.task !== task.id) {
                return toolError(
                  `refused: ${repository}'s preview is held by task ${holder.task} ` +
                    `on ${holder.node}, session ${holder.session ?? "none"}, since ` +
                    `${holder.ts}; not ${task.id}. Nothing was written.`,
                );
              }
              await store().appendJournalLine(
                `${input.node}: preview released`,
                () =>
                  previewReleasedLine({
                    ts: timestamp(now),
                    repository,
                    task: task.id,
                  }),
              );
              const released = ok({ released: true });
              await recordIdempotentResult(
                idempotencyFor(
                  "preview_reserve",
                  input.idempotencyKey,
                  argsHash,
                ),
                released,
              );
              return released;
            }

            if (holder !== null && holder.task !== task.id) {
              return toolError(
                `refused: ${repository}'s preview is held by task ${holder.task} ` +
                  `on ${holder.node}, session ${holder.session ?? "none"}, since ` +
                  `${holder.ts}. Nothing was written.`,
              );
            }

            let reservedSince: string;
            if (holder !== null) {
              // The caller's own task already holds it: a re-dispatch,
              // writing no second line (criterion 6).
              reservedSince = holder.ts;
            } else {
              const ts = timestamp(now);
              const written = await store().appendJournalLine(
                `${input.node}: preview reserved`,
                () =>
                  previewReservedLine({
                    ts,
                    repository,
                    pr: refs[0]!,
                    node: input.node,
                    task: task.id,
                    session: input.session!,
                  }),
              );
              // Derive again at the commit just made (F1): a concurrent
              // caller that also found the stack free may have committed
              // its own line first. If so, release this task's own line
              // and refuse, naming the earlier holder.
              const reread = parseJournal(
                await store().readJournalAt(written.sha),
              );
              const holderAfter = activePreviewReservation(
                reread.previewReserved,
                reread.previewReleased,
                repository,
                openTaskIds,
              );
              if (holderAfter !== null && holderAfter.task !== task.id) {
                await store().appendJournalLine(
                  `${input.node}: preview released`,
                  () =>
                    previewReleasedLine({
                      ts: timestamp(now),
                      repository,
                      task: task.id,
                    }),
                );
                return toolError(
                  `refused: ${repository}'s preview is held by task ${holderAfter.task} ` +
                    `on ${holderAfter.node}, session ${holderAfter.session ?? "none"}, ` +
                    `since ${holderAfter.ts}, taken before this reservation. This ` +
                    `task's own reservation was released. Nothing stands from this call.`,
                );
              }
              reservedSince = ts;
            }

            let verification: PullRequestDetailsAnswer | undefined;
            try {
              verification = await pullRequestDetails().describe(refs);
            } catch (err) {
              const reason = describeError(err);
              verification = {
                readable: [],
                unreadable: refs.map((ref) => ({ ref, reason })),
              };
            }
            const runs = await previewRunEntries(
              deploy,
              refs,
              verification,
              true,
            );
            const final = ok({
              preview: runs,
              reservation: {
                repository,
                task: task.id,
                node: input.node,
                pr: refs[0]!,
                session: input.session,
                since: reservedSince,
              },
            });
            await recordIdempotentResult(
              idempotencyFor("preview_reserve", input.idempotencyKey, argsHash),
              final,
            );
            return final;
          },
        ),
      ),
  );

  server.registerTool(
    "task_close",
    {
      title: "Close a task",
      description:
        "Records a task's result (status, summary, pull request, commit, token " +
        "counts) and runs the close-out: a `closed` step moves the node on (an " +
        "executed node enters verifying with a check node; a verified check node " +
        "completes its parent). Each ask becomes an open decision, whatever the " +
        "status. `blocked` or `needs-judgment` with asks leaves the node gated by " +
        "those decisions, and it offers its step again once they are answered; " +
        "without asks the node is held for the owner. A verification closed " +
        "`blocked` has failed: the verified node offers `execute` again for the " +
        "rework, with no owner action. A scope that " +
        "changed since the task opened closes it as needs-judgment. A planning step " +
        "delivers the title, outcome and documents here, applied at close. Pull " +
        "requests are merged by the service, never by the session: a planning " +
        "step's at its close, an execute step's when its verification closes; a " +
        "pull request that cannot be merged refuses the close, and so does one " +
        "with commits made after its last execute task closed. Give `branch` " +
        "instead of `pr` and the service opens the pull request. Answers `stop` " +
        "when the session should return to the owner. " +
        WARNINGS_NOTE,
      inputSchema: {
        taskId: z.string().regex(/^T\d{3,}$/),
        status: z.enum(
          TASK_STATUSES.filter((s) => s !== "open") as [string, ...string[]],
        ),
        summary: z
          .string()
          .min(1)
          .describe("What the task delivered, in at most sixty words."),
        pr: z
          .string()
          .regex(/^[\w.-]+\/[\w.-]+#\d+$/)
          .optional()
          .describe("owner/repo#number"),
        ref: z.string().optional().describe("The commit the result landed at."),
        tokensIn: z.number().int().nonnegative().optional(),
        tokensOut: z.number().int().nonnegative().optional(),
        asks: z
          .array(
            z.object({
              question: z.string().min(1),
              options: z.array(z.string().min(1)).optional(),
              default: z.string().min(1),
              parked: z
                .boolean()
                .optional()
                .describe(
                  "Parks the decision: kept in the plan, stopping no step. Refused on anything but a closed close, naming the status.",
                ),
            }),
          )
          .optional()
          .describe(
            "Questions for the owner; each becomes an open decision on the node.",
          ),
        title: z.string().min(1).optional(),
        outcome: z
          .string()
          .min(1)
          .optional()
          .describe("What a plan step delivers: the node's outcome sentence."),
        docs: z
          .object({
            plan: z.string().min(1).nullable().optional(),
            spec: z.string().min(1).nullable().optional(),
          })
          .optional()
          .describe("The documents a plan or specify step delivers."),
        next: z
          .enum(["execute", "break down"])
          .optional()
          .describe(
            "What a `plan` or `specify` step closing `closed` says the node offers next. A `specify` step closing `closed` must give it.",
          ),
        fence: z
          .string()
          .regex(FENCE_NAME)
          .nullable()
          .optional()
          .describe(
            "What a `specify` step closing `closed` delivers as the node's " +
              "fence, by name, as it delivers `docs` and `next`. Refused when " +
              "the name is not in the registry, or its resolved roles omit " +
              "implementer.",
          ),
        acceptanceCheck: nodeSchema.shape.acceptanceCheck.describe(
          "What a `specify` step closing `closed` delivers as the node's " +
            "acceptance check, by paths and a command, as it delivers " +
            "`fence`, `docs` and `next`. Refused, naming the path and the " +
            "fence entry, unless every path is provably disjoint from the " +
            "node's fence.",
        ),
        criteria: nodeSchema.shape.criteria.describe(
          "What a `plan` or `specify` step closing `closed` delivers as " +
            "the node's criteria, by id and text, as it delivers `docs`, " +
            "`title` and `outcome`.",
        ),
        estimateMinutes: nodeSchema.shape.estimateMinutes.describe(
          "The execute step's own estimate, in whole minutes, 1 to " +
            "1440, delivered at a `plan` or `specify` step's close with " +
            "status `closed`, as `title`, `outcome` and `docs` are. " +
            "Advisory, like budget and mergeRule: not part of the node's scope.",
        ),
        complexity: levelInputSchema
          .optional()
          .describe(
            "What a `plan` or `specify` step closing `closed` delivers " +
              "as the node's complexity, by level (1 to 5) and basis, as " +
              "it delivers `criteria`.",
          ),
        questions: nodeSchema.shape.questions.describe(
          "What a `specify` step closing `closed` delivers as the " +
            "node's questions, 1 to 10 strings, as it delivers `criteria`. " +
            'A close with `next: "break down"` is refused unless the ' +
            "node carries questions once this close's own fields are " +
            "applied: an interior node's check node has criteria to read " +
            "nowhere else.",
        ),
        tools: nodeSchema.shape.tools.describe(
          "What a `specify` step closing `closed` delivers as the node's " +
            "tools, by the three points (beforeClose, atVerify, " +
            "afterMerge), as it delivers `fence`, `docs` and `next`.",
        ),
        branch: z
          .string()
          .min(1)
          .optional()
          .describe(
            "The branch the work is on, when no pull request is open yet: the service opens one.",
          ),
        repo: z
          .string()
          .regex(/^[\w.-]+\/[\w.-]+$/)
          .optional()
          .describe(
            "The repository of `branch`, owner/name; default: the project.",
          ),
        showcase: showcaseSchema
          .optional()
          .describe(
            "At most twelve entries, each a title and a path in the pull " +
              "request's repository, or one entry marked `report`. A path " +
              "is refused if it is absolute, leaves the repository, or is " +
              "not in the pull request's tree at its head.",
          ),
        findings: findingsSchema
          .optional()
          .describe(
            "What a verify close found: at most 20 entries, each a kind " +
              "from the project's finding-kind set and one line of text " +
              "of at most 200 characters. Refused on any step but verify, " +
              "and when a kind is outside the set, naming the kind and " +
              "the set. A close with none is accepted and counted as none.",
          ),
        faults: faultsSchema
          .optional()
          .describe(
            `Friction the closing session saw: at most ${FAULT_MAX_ENTRIES} ` +
              "entries, each a kind and one line of text of at most " +
              `${FINDING_TEXT_MAX_CHARS} characters, shaped as findings is. ` +
              "Never stored on the task: each becomes one entry on the " +
              'project\'s improvement list, with source "session" and the ' +
              "task's node as its place. On any step and any status; a " +
              "close with none is accepted and counted as none.",
          ),
        acceptance: acceptanceRecordSchema
          .optional()
          .describe(
            "What a verify close's command ran, on a node with an " +
              "acceptance check: `command`, character-identical to the " +
              "node's `acceptanceCheck.command` or the close is refused, " +
              "naming both; `exitCode`, recorded and read by nothing; " +
              "`output`, at least one character, bounded at 8,000 and " +
              "refused over 200,000. A closed close on such a node " +
              "without this is refused, naming the node's command. " +
              "Refused on any step but verify.",
          ),
        verdicts: verdictsSchema
          .optional()
          .describe(
            "What a verify close records on each of the verified node's " +
              "criteria: at most 20 entries, each an id of a criterion, " +
              "a verdict of met, not met or not assessed, and optional " +
              "text of at most 200 characters. An unknown or repeated " +
              "id is refused, naming the id and the node. On a node " +
              "with criteria, a closed close must carry met for every " +
              "one, and a blocked close at least one not met; a node " +
              "with no criteria, or no criteria entries, takes every " +
              "verify close exactly as before. Refused on any step but " +
              "verify.",
          ),
        report: z
          .string()
          .min(1)
          .optional()
          .describe(
            "The review round's full text: at least one character, at " +
              `most ${REPORT_MAX_CHARS}, refused over that naming the cap. ` +
              "Required at a verify close's closed, blocked and " +
              "needs-judgment, naming the node when missing; a stale " +
              "close, which no session makes, carries none and is not " +
              "refused. Written, in this close's own commit, to the " +
              "state repository at orchestration/reviews/<verified " +
              "node>/<round>-<task>.md, opening with the verified node, " +
              "the check node, the task, the status, the session, the " +
              "model, the date and the node's pull requests, then the " +
              "report verbatim. Refused on any step but verify.",
          ),
        session: sessionField,
        idempotencyKey: idempotencyField,
      },
    },
    async (input) =>
      run(async () => {
        const result = await withIdempotency(
          "task_close",
          input.idempotencyKey,
          input,
          async (argsHash) => {
            // The node's scope at the task's base commit, for the stop
            // condition; a task from before the loop has no base. `base`
            // is set once, at task_open, and never moves, so reading it
            // ahead of `write` opens no window the way reading the task
            // or the node for anything else would (P4-N073).
            const base = await store().read();
            const openTask = base.state?.tasks.find(
              (t) => t.id === input.taskId,
            );
            let scopeAtBase: string | null = null;
            if (openTask?.base) {
              const atBase = await store().readStateAt(openTask.base);
              const there = atBase.state?.nodes.find(
                (n) => n.id === openTask.node,
              );
              if (there) scopeAtBase = scopeOf(there);
            }
            const mergeRuleSetting = await readMergeRuleSettingAt(base.sha);
            // `fenceRequired` (P6-N005, child A2, criterion 15): a
            // specify step closing `closed` may not leave the node
            // without a fence when the project's own setting says so.
            if (input.status === "closed" && openTask?.step === "specify") {
              const headNodeAtBase = base.state?.nodes.find(
                (n) => n.id === openTask.node,
              );
              const endsWithoutFence =
                (input.fence !== undefined
                  ? input.fence
                  : (headNodeAtBase?.fence ?? null)) === null;
              if (endsWithoutFence && (await isFenceRequired())) {
                return toolError(
                  "refused: orchestration/orchestrator.json's fenceRequired " +
                    "is true; a specify step cannot close closed and leave " +
                    "the node without a fence. Nothing was committed.",
                );
              }
            }
            // A mailbox is never a node's pull request (P5-N043,
            // criterion 9): refused here, before anything else, rather
            // than left to fail later at the merge (where it would in
            // any case, since a mailbox is always a draft).
            if (input.pr !== undefined) {
              const registeredJournal = await store().readJournalAt(base.sha);
              const mailboxes = registeredMailboxes(
                parseWatchJournal(registeredJournal).mailboxRegistered,
              );
              if (mailboxes.has(input.pr)) {
                return toolError(
                  `refused: ${input.pr} is a registered mailbox, never a node's pull request. Nothing was committed.`,
                );
              }
            }
            // The pull request: opened here for a branch that has none,
            // and merged here when this close is the done decision. Both
            // run as `write`'s step, against the state the write itself
            // reads, so they happen only once the close has trialled clean
            // against the invariants, and never twice if the branch moves
            // and the write retries (P4-N073).
            let pr: string | undefined = input.pr;
            let merged: string[] = [];
            let mergeCommits: Array<{ ref: string; sha: string }> = [];
            let leftOut: Array<{ ref: string; replacedBy: string }> = [];
            let mergedNodeId: string | undefined;
            let mergedNodeForTools: Node | undefined;
            let mergedStateForTools: State | undefined;
            let headAtClose: string | undefined;
            // Criterion 8 (P6-N008): true only when every one of the
            // verified node's pull requests is already merged on
            // GitHub and no parked decision also defers it — set
            // below, inside `step`, before the merge rule's own
            // deferral would otherwise hold the check node gated.
            let alreadyMerged = false;
            // Informational only (the specification, Also: "At blocked
            // or needs-judgment ... the files outside the fence are
            // named in the answer so the next task knows"): best
            // effort, never refuses the close and never thrown past.
            let filesOutsideFence: string[] | undefined;
            // Same, for a file inside the node's acceptance check
            // (P6-N006, child A2, criterion 5): named in the answer at
            // a blocked or needs-judgment close, never refusing it.
            let filesInsideAcceptanceCheck: string[] | undefined;
            // The fifth check's own informational reading (P6-N007,
            // child A2, criterion 11): each effective `beforeClose`
            // tool's recorded verdict, or its absence, named in the
            // answer at a blocked or needs-judgment close — read-only,
            // never dispatching, and best effort like the two above.
            let toolRunStatuses:
              | Array<{
                  workflow: string;
                  verdict: string;
                  runUrl?: string;
                  conclusion?: string;
                }>
              | undefined;
            // The verified node's effective `atVerify` tools, read at
            // this `verify` close (P6-N007, child A3, criteria 4 to
            // 6): recorded on the task and named in the answer
            // whichever way a verdict falls (D610) — never refuses
            // this close, on any status.
            let verifyToolRuns: ToolRunResult[] | undefined;
            // The per-criterion test results read from those tool
            // runs' reports (docs/specs/
            // p5-n128-test-result-on-a-criterion.md, What the close
            // records): absent when the verified node's criteria name
            // no test, or no report was read at all.
            let verifyTestResults: TestResultEntry[] | undefined;
            // The supersession (P2-N255): the earlier task this close's
            // own pull request replaces, its pull request, and what
            // GitHub's comment-and-close call answered, when it ran.
            let supersedeTaskId: string | undefined;
            let supersedePrRef: string | undefined;
            let supersedeGithubError: string | undefined;
            const step = async (state: State): Promise<void> => {
              const task = state.tasks.find((t) => t.id === input.taskId);
              const headNode = state.nodes.find((n) => n.id === task?.node);
              // A finding's kind is read against the project's own set
              // (P6-N011, criterion 7), on every status, before
              // anything commits, naming the kind and the set.
              if (input.findings !== undefined && input.findings.length > 0) {
                const { findingKinds } = await measureSettings();
                for (const finding of input.findings) {
                  if (!findingKinds.includes(finding.kind)) {
                    throw new NotFoundError(
                      `refused: finding kind ${JSON.stringify(finding.kind)} is outside the project's set (${findingKinds.join(", ")}). Nothing was committed.`,
                    );
                  }
                }
              }
              const accepted =
                input.status === "closed" &&
                task !== undefined &&
                task.status === "open" &&
                headNode !== undefined &&
                !(scopeAtBase !== null && scopeAtBase !== scopeOf(headNode));
              if (
                !accepted &&
                task !== undefined &&
                headNode !== undefined &&
                task.step === "execute" &&
                (headNode.fence || headNode.acceptanceCheck)
              ) {
                const prRef = pr ?? task.pr;
                if (prRef !== null) {
                  try {
                    const files = await pullRequests().changedFiles(prRef);
                    if (headNode.fence) {
                      const resolved = resolveFence(state, headNode.fence);
                      filesOutsideFence = outsideFenceFiles(files, resolved);
                    }
                    if (headNode.acceptanceCheck) {
                      filesInsideAcceptanceCheck = insideAcceptanceCheckFiles(
                        files,
                        headNode.acceptanceCheck,
                      );
                    }
                  } catch {
                    // Best effort: omitted from the answer rather than
                    // blocking a close this check does not gate.
                  }
                }
              }
              if (
                !accepted &&
                task !== undefined &&
                headNode !== undefined &&
                task.step === "execute"
              ) {
                const settings = await toolsSettings();
                const workflows = effectiveTools(
                  headNode,
                  "beforeClose",
                  settings,
                );
                const prRef = pr ?? task.pr;
                if (workflows.length > 0 && prRef !== null) {
                  try {
                    const prState = await pullRequests().get(prRef);
                    const journalText = await store().readJournalAt(
                      await store().headSha(),
                    );
                    toolRunStatuses = workflows.map((workflow) => {
                      const status = readToolRunStatus(
                        journalText,
                        headNode.id,
                        "beforeClose",
                        workflow,
                        prState.headSha,
                      );
                      return {
                        workflow: status.workflow,
                        verdict: status.verdict,
                        ...(status.runUrl !== undefined
                          ? { runUrl: status.runUrl }
                          : {}),
                        ...(status.conclusion !== undefined
                          ? { conclusion: status.conclusion }
                          : {}),
                      };
                    });
                  } catch {
                    // Best effort, as the fence and acceptance-check
                    // readings above are.
                  }
                }
              }
              // The verification point (P6-N007, child A3, criteria 4
              // to 6): on every status, never gated by `accepted` —
              // D610 refuses no close for a tool run, whichever way it
              // falls, so this always runs on a `verify` close of a
              // check node, through A2's own module.
              if (
                task !== undefined &&
                headNode !== undefined &&
                task.step === "verify" &&
                headNode.kind === "check" &&
                headNode.parent !== null
              ) {
                const verifiedForTools = state.nodes.find(
                  (n) => n.id === headNode.parent,
                );
                if (verifiedForTools !== undefined) {
                  const atVerifySettings = await toolsSettings();
                  const atVerifyWorkflows = effectiveTools(
                    verifiedForTools,
                    "atVerify",
                    atVerifySettings,
                  );
                  const atVerifyRefs = pullRequestsOf(
                    state,
                    verifiedForTools.id,
                  );
                  if (atVerifyWorkflows.length > 0 && atVerifyRefs.length > 0) {
                    const toolRepo = repositoryOf(verifiedForTools, state);
                    const [atVerifyOwner, atVerifyRepoName] = toolRepo.split(
                      "/",
                    ) as [string, string];
                    const { owner: projectOwner, repo: projectRepo } =
                      requireProject();
                    const resolvedToolFence = verifiedForTools.fence
                      ? resolveFence(state, verifiedForTools.fence)
                      : null;
                    const atVerifyClient = toolRun(
                      atVerifyOwner,
                      atVerifyRepoName,
                    );
                    const atVerifyDeps = {
                      dispatch: atVerifyClient,
                      read: atVerifyClient,
                      readJournal: async () =>
                        store().readJournalAt(await store().headSha()),
                      appendJournalLine: (
                        message: string,
                        buildLine: () => string,
                      ) => store().appendJournalLine(message, buildLine),
                      now,
                    };
                    let atVerifyDefaultBranch: string | undefined;
                    try {
                      atVerifyDefaultBranch =
                        await pullRequests().defaultBranch(toolRepo);
                    } catch {
                      atVerifyDefaultBranch = undefined;
                    }
                    // The per-criterion test result (docs/specs/
                    // p5-n128-test-result-on-a-criterion.md, criteria
                    // 3 and 7): read only when the verified node names
                    // at least one `test`; otherwise every entry below
                    // takes `report: { kind: "none" }` and no artifact
                    // call is made at all.
                    const testCriteria = (
                      verifiedForTools.criteria ?? []
                    ).filter(
                      (c): c is Criterion & { test: string } =>
                        c.test !== undefined,
                    );
                    const readReports: Array<{
                      reportIndex: number;
                      report: ToolReport;
                      runUrl: string;
                    }> = [];
                    const reportFor = async (
                      runUrl: string | null,
                      identifier: string,
                    ): Promise<{
                      field: ToolRunReport;
                      read?: { report: ToolReport; runUrl: string };
                    }> => {
                      if (testCriteria.length === 0) {
                        return { field: { kind: "none" } };
                      }
                      const runId = runIdFromUrl(
                        runUrl,
                        atVerifyOwner,
                        atVerifyRepoName,
                      );
                      if (runId === null) {
                        return {
                          field: {
                            kind: "unread",
                            reason: `required a run URL on ${toolRepo}; found ${runUrl ?? "none"}`,
                          },
                        };
                      }
                      const result = await readToolReport(atVerifyClient, {
                        owner: atVerifyOwner,
                        repo: atVerifyRepoName,
                        runId,
                        identifier,
                      });
                      if (result.kind === "unread") {
                        return {
                          field: { kind: "unread", reason: result.reason },
                        };
                      }
                      return {
                        field: {
                          kind: "read",
                          count: result.report.tests.length,
                        },
                        read: { report: result.report, runUrl: runUrl! },
                      };
                    };
                    const results: ToolRunResult[] = [];
                    for (const ref of atVerifyRefs) {
                      const parsedPr = parsePullRequestRef(ref);
                      let subjectCommit: string | undefined;
                      try {
                        subjectCommit = (await pullRequests().get(ref)).headSha;
                      } catch (err) {
                        for (const workflow of atVerifyWorkflows) {
                          results.push({
                            workflow,
                            pullRequest: ref,
                            verdict: "unread",
                            error: `could not read ${ref}'s head commit: ${describeError(err)}`,
                            report: { kind: "none" },
                          });
                        }
                        continue;
                      }
                      for (const workflow of atVerifyWorkflows) {
                        if (atVerifyDefaultBranch === undefined) {
                          results.push({
                            workflow,
                            pullRequest: ref,
                            verdict: "unread",
                            error: `could not read ${toolRepo}'s default branch`,
                            report: { kind: "none" },
                          });
                          continue;
                        }
                        try {
                          const outcome = await ensureToolRun(atVerifyDeps, {
                            owner: atVerifyOwner,
                            repo: atVerifyRepoName,
                            workflowFile: workflow,
                            node: verifiedForTools.id,
                            task: task.id,
                            point: "atVerify",
                            subjectCommit,
                            dispatchedRef: atVerifyDefaultBranch,
                            attributes: {
                              project: `${projectOwner}/${projectRepo}`,
                              node: verifiedForTools.id,
                              title: verifiedForTools.title,
                              stage: verifiedForTools.stage,
                              repository: toolRepo,
                              task: task.id,
                              step: "verify",
                              pullRequest: ref,
                              pullRequestNumber: parsedPr?.number ?? null,
                              fence: resolvedToolFence
                                ? {
                                    name: verifiedForTools.fence!,
                                    include: resolvedToolFence.include,
                                    exclude: resolvedToolFence.exclude,
                                  }
                                : null,
                              acceptanceCheck: verifiedForTools.acceptanceCheck
                                ? {
                                    paths:
                                      verifiedForTools.acceptanceCheck.paths,
                                  }
                                : null,
                            },
                          });
                          if (outcome.kind === "pending") {
                            results.push({
                              workflow,
                              pullRequest: ref,
                              verdict: "unread",
                              report: { kind: "none" },
                            });
                          } else if (outcome.kind === "passed") {
                            const identifier = toolRunIdentifier(
                              verifiedForTools.id,
                              "atVerify",
                              workflow,
                              subjectCommit,
                            );
                            const { field, read } = await reportFor(
                              outcome.runUrl,
                              identifier,
                            );
                            if (read !== undefined) {
                              readReports.push({
                                reportIndex: results.length,
                                report: read.report,
                                runUrl: read.runUrl,
                              });
                            }
                            results.push({
                              workflow,
                              pullRequest: ref,
                              verdict: "passed",
                              report: field,
                            });
                          } else {
                            const identifier = toolRunIdentifier(
                              verifiedForTools.id,
                              "atVerify",
                              workflow,
                              subjectCommit,
                            );
                            const { field, read } = await reportFor(
                              outcome.runUrl,
                              identifier,
                            );
                            if (read !== undefined) {
                              readReports.push({
                                reportIndex: results.length,
                                report: read.report,
                                runUrl: read.runUrl,
                              });
                            }
                            results.push({
                              workflow,
                              pullRequest: ref,
                              verdict: "failed",
                              conclusion: outcome.conclusion,
                              ...(outcome.runUrl !== null
                                ? { runUrl: outcome.runUrl }
                                : {}),
                              report: field,
                            });
                          }
                        } catch (err) {
                          results.push({
                            workflow,
                            pullRequest: ref,
                            verdict: "unread",
                            error: `could not start or read ${verifiedForTools.id}'s verification tool ${workflow}: ${describeError(err)}`,
                            report: { kind: "none" },
                          });
                        }
                      }
                    }
                    verifyToolRuns = results;
                    // Criterion 7: where no report was read at all, no
                    // testResults is recorded — the reason stands on
                    // toolRuns, per entry, instead.
                    if (testCriteria.length > 0 && readReports.length > 0) {
                      verifyTestResults = testCriteria.map((criterion) => {
                        let best:
                          | {
                              result: ToolReportResult;
                              ranAt: string;
                              runUrl: string;
                              reportIndex: number;
                            }
                          | undefined;
                        for (const {
                          reportIndex,
                          report,
                          runUrl,
                        } of readReports) {
                          const found = report.tests.find(
                            (t) => t.name === criterion.test,
                          );
                          if (found === undefined) continue;
                          const ranAt = found.ranAt ?? report.ranAt;
                          if (
                            best === undefined ||
                            ranAt > best.ranAt ||
                            (ranAt === best.ranAt &&
                              reportIndex < best.reportIndex)
                          ) {
                            best = {
                              result: found.result,
                              ranAt,
                              runUrl,
                              reportIndex,
                            };
                          }
                        }
                        return best === undefined
                          ? {
                              id: criterion.id,
                              test: criterion.test,
                              result: "not-found" as const,
                            }
                          : {
                              id: criterion.id,
                              test: criterion.test,
                              result: best.result,
                              ranAt: best.ranAt,
                              runUrl: best.runUrl,
                            };
                      });
                    }
                  }
                }
              }
              if (!accepted) return;
              if (pr === undefined && task.pr === null && input.branch) {
                pr = await pullRequests().create({
                  repo: input.repo ?? repositoryOf(headNode, state),
                  branch: input.branch,
                  title: `${headNode.id} ${task.step}: ${headNode.title}`,
                  body: `${input.summary}\n\nTask ${task.id} on node ${headNode.id}, opened by the orchestration service at task_close.`,
                });
              }
              // The base and the fence (P6-N005, child A2, The order of
              // the checks): the base before the fence, because a wrong
              // base makes the changed files the wrong set to judge.
              // Execute step only; a plan, specify or break down close
              // is checked against neither (criterion 13).
              let prState: PullRequestState | undefined;
              if (task.step === "execute") {
                const prRef = pr ?? task.pr;
                if (prRef !== null) {
                  try {
                    prState = await pullRequests().get(prRef);
                  } catch (err) {
                    throw new NotFoundError(
                      `refused: could not read ${prRef} to check its base: ${describeError(err)}. Nothing was committed.`,
                    );
                  }
                  const repo = repositoryOf(headNode, state);
                  let defaultBranch: string;
                  try {
                    defaultBranch = await pullRequests().defaultBranch(repo);
                  } catch (err) {
                    throw new NotFoundError(
                      `refused: could not read ${repo}'s default branch to check ${prRef}'s base: ${describeError(err)}. Nothing was committed.`,
                    );
                  }
                  if (prState.baseRef !== defaultBranch) {
                    throw new NotFoundError(
                      `refused: ${prRef}'s base is ${prState.baseRef}, not ${repo}'s default branch (${defaultBranch}). Nothing was committed.`,
                    );
                  }
                  if (headNode.fence || headNode.acceptanceCheck) {
                    let files: ChangedFile[];
                    try {
                      files = await pullRequests().changedFiles(prRef);
                    } catch (err) {
                      throw new NotFoundError(
                        `refused: could not read ${prRef}'s changed files to check ${headNode.id}'s ${headNode.fence ? `fence ${headNode.fence}` : "acceptance check"}: ${describeError(err)}. Nothing was committed.`,
                      );
                    }
                    // Check 3 (P6-N006, child A2, criterion 2): a file
                    // inside the acceptance check, whether or not the
                    // node also has a fence — before check 4, the
                    // fence, since the disjointness rule already puts
                    // every acceptance-check path outside the fence.
                    if (headNode.acceptanceCheck) {
                      const inside = insideAcceptanceCheckFiles(
                        files,
                        headNode.acceptanceCheck,
                      );
                      if (inside.length > 0) {
                        const shown = inside.slice(0, 10);
                        const more = inside.length - shown.length;
                        throw new NotFoundError(
                          `refused: ${prRef} touches ${inside.length} file(s) inside ${headNode.id}'s acceptance check: ${shown.join(", ")}${more > 0 ? `, and ${more} more` : ""}. Nothing was committed.`,
                        );
                      }
                    }
                    if (headNode.fence) {
                      const resolved = resolveFence(state, headNode.fence);
                      const outside = outsideFenceFiles(files, resolved);
                      if (outside.length > 0) {
                        const shown = outside.slice(0, 10);
                        const more = outside.length - shown.length;
                        throw new NotFoundError(
                          `refused: ${prRef} touches ${outside.length} file(s) outside ${headNode.id}'s fence ${headNode.fence}: ${shown.join(", ")}${more > 0 ? `, and ${more} more` : ""}. Nothing was committed.`,
                        );
                      }
                    }
                  }
                  // The fifth check (P6-N007, child A2, criterion 9):
                  // last, after the fence check, and the only one of
                  // the five that starts work. For each tool of the
                  // effective `beforeClose` list, in order: a pass
                  // lets the close through to the next one; a failure
                  // or no verdict yet refuses the close, naming the
                  // workflow and, for a failure, the run's URL and
                  // conclusion, or, for no verdict yet, that the close
                  // is to be called again. An empty effective list
                  // makes no GitHub call (A1, criterion 7).
                  const beforeCloseSettings = await toolsSettings();
                  const beforeCloseTools = effectiveTools(
                    headNode,
                    "beforeClose",
                    beforeCloseSettings,
                  );
                  if (beforeCloseTools.length > 0) {
                    const { owner: projectOwner, repo: projectRepo } =
                      requireProject();
                    const [toolOwner, toolRepoName] = repo.split("/") as [
                      string,
                      string,
                    ];
                    const parsedPr = parsePullRequestRef(prRef);
                    const resolvedToolFence = headNode.fence
                      ? resolveFence(state, headNode.fence)
                      : null;
                    const toolRunClient = toolRun(toolOwner, toolRepoName);
                    const toolRunDeps = {
                      dispatch: toolRunClient,
                      read: toolRunClient,
                      readJournal: async () =>
                        store().readJournalAt(await store().headSha()),
                      appendJournalLine: (
                        message: string,
                        buildLine: () => string,
                      ) => store().appendJournalLine(message, buildLine),
                      now,
                    };
                    for (const workflow of beforeCloseTools) {
                      let outcome: ToolCheckOutcome;
                      try {
                        outcome = await ensureToolRun(toolRunDeps, {
                          owner: toolOwner,
                          repo: toolRepoName,
                          workflowFile: workflow,
                          node: headNode.id,
                          task: task.id,
                          point: "beforeClose",
                          subjectCommit: prState.headSha,
                          dispatchedRef: defaultBranch,
                          attributes: {
                            project: `${projectOwner}/${projectRepo}`,
                            node: headNode.id,
                            title: headNode.title,
                            stage: headNode.stage,
                            repository: repo,
                            task: task.id,
                            step: task.step,
                            pullRequest: prRef,
                            pullRequestNumber: parsedPr?.number ?? null,
                            fence: resolvedToolFence
                              ? {
                                  name: headNode.fence!,
                                  include: resolvedToolFence.include,
                                  exclude: resolvedToolFence.exclude,
                                }
                              : null,
                            acceptanceCheck: headNode.acceptanceCheck
                              ? { paths: headNode.acceptanceCheck.paths }
                              : null,
                          },
                        });
                      } catch (err) {
                        throw new NotFoundError(
                          `refused: could not start or read ${headNode.id}'s before-close tool ${workflow}: ${describeError(err)}. Nothing was committed.`,
                        );
                      }
                      if (outcome.kind === "failed") {
                        throw new NotFoundError(
                          `refused: ${headNode.id}'s before-close tool ${workflow} failed (${outcome.conclusion}): ${outcome.runUrl ?? "no run URL"}. Nothing was committed.`,
                        );
                      }
                      if (outcome.kind === "pending") {
                        throw new NotFoundError(
                          `refused: ${headNode.id}'s before-close tool ${workflow} is still running; call task_close again once it finishes. Nothing was committed.`,
                        );
                      }
                    }
                  }
                }
                // The supersession (P2-N255): a pull request this
                // close records on a node that already carries a
                // different, unmerged, not-yet-superseded pull
                // request from an earlier closed execute task in the
                // same repository is marked superseded, in this
                // close's own commit, and closed on GitHub with a
                // comment naming the new one — the comment first, so
                // the closed pull request shows why. A GitHub refusal
                // there does not fail this close: the record stands,
                // and the close's answer and the journal name what
                // was refused.
                if (prRef !== null) {
                  const candidate = taskToSupersede(
                    state,
                    task.node,
                    task.id,
                    prRef,
                  );
                  if (candidate && candidate.pr !== null) {
                    let candidateState: PullRequestState | undefined;
                    try {
                      candidateState = await pullRequests().get(candidate.pr);
                    } catch {
                      // Unreadable: left alone rather than guessed; a
                      // later close on this node tries again.
                      candidateState = undefined;
                    }
                    if (candidateState && !candidateState.merged) {
                      supersedeTaskId = candidate.id;
                      supersedePrRef = candidate.pr;
                      if (candidateState.open) {
                        try {
                          await pullRequests().comment(
                            candidate.pr,
                            `Superseded by ${prRef} on ${headNode.id}.`,
                          );
                          await pullRequests().close(candidate.pr);
                        } catch (err) {
                          supersedeGithubError = describeError(err);
                        }
                      }
                    }
                  }
                }
              }
              // A showcase path is read against the pull request's tree at
              // its head, before anything merges (P5-N056, criterion 1):
              // thrown here, this refuses the whole close with nothing
              // committed, the same as a scope or invariant refusal would.
              if (input.showcase !== undefined && input.showcase.length > 0) {
                const showcasePr = pr ?? task.pr;
                if (showcasePr === null) {
                  throw new NotFoundError(
                    "refused: a showcase needs a pull request; give `pr` or `branch`. Nothing was committed.",
                  );
                }
                const parsedShowcaseRef = parsePullRequestRef(showcasePr);
                if (parsedShowcaseRef === null) {
                  throw new NotFoundError(
                    `${showcasePr} is not owner/repo#number`,
                  );
                }
                const showcaseHeadSha = (await pullRequests().get(showcasePr))
                  .headSha;
                for (const entry of input.showcase) {
                  try {
                    await showcaseFiles().statFile(
                      parsedShowcaseRef.owner,
                      parsedShowcaseRef.repo,
                      showcaseHeadSha,
                      entry.path,
                    );
                  } catch (err) {
                    if (err instanceof ShowcaseFileNotFoundError) {
                      throw new NotFoundError(
                        `refused: showcase entry ${JSON.stringify(entry.path)} is not in ${showcasePr}'s tree at its head (${showcaseHeadSha.slice(0, 7)}). Nothing was committed.`,
                      );
                    }
                    throw err;
                  }
                }
              }
              // Criterion 8 (P6-N008): a verify close whose pull
              // requests are already merged does the done move in
              // this commit rather than holding gated for the merge
              // rule — the rule's purpose is served once every pull
              // request is merged, hand-merge included. A parked
              // decision still defers the node regardless of merge
              // state (criterion 9), so this reads only when none is
              // open. One GET per pull request, through the same App
              // client `ensureMerged` and `merge_rule_check` already
              // use (F7): no new grant.
              if (task.step === "verify" && headNode.kind === "check") {
                const parent =
                  headNode.parent === null
                    ? undefined
                    : state.nodes.find((n) => n.id === headNode.parent);
                if (
                  parent &&
                  openParkedDecisions(state, parent.id).length === 0 &&
                  effectiveMergeRule(parent, mergeRuleSetting) ===
                    "owner-approves"
                ) {
                  const refs = mergeSetOf(state, parent.id);
                  if (refs.length > 0) {
                    alreadyMerged = true;
                    for (const ref of refs) {
                      if (!(await pullRequests().get(ref)).merged) {
                        alreadyMerged = false;
                        break;
                      }
                    }
                  }
                }
              }
              const toMerge = mergesAtClose(
                state,
                task,
                pr ?? task.pr,
                mergeRuleSetting,
              );
              const verified =
                task.step === "verify" ? (headNode.parent ?? null) : null;
              // Set before `ensureMerged` is awaited, not after: a refusal
              // it throws still names the node a refused merge was for
              // (P2-N163).
              mergedNodeId = verified ?? headNode.id;
              mergedNodeForTools = state.nodes.find(
                (n) => n.id === mergedNodeId,
              );
              mergedStateForTools = state;
              if (verified !== null) {
                await requirePendingDocs(
                  store(),
                  pullRequests,
                  state,
                  verified,
                );
              }
              const ensured = await ensureMerged(
                pullRequests,
                toMerge,
                undefined,
                verified === null ? new Map() : expectedHeads(state, verified),
                verified === null
                  ? new Map()
                  : supersededPullRequestsOf(state, verified),
              );
              merged = ensured.merged;
              mergeCommits = ensured.mergeCommits;
              leftOut = ensured.leftOut;
              // An execute step's pull request waits for its verification.
              // Its head at this close is recorded as the task's commit:
              // the merge later refuses a pull request that has moved on,
              // since those commits would belong to no task.
              const waiting = pr ?? task.pr;
              if (task.step === "execute" && waiting !== null) {
                headAtClose =
                  prState?.headSha ??
                  (await pullRequests().get(waiting)).headSha;
              }
            };
            let closed: CloseResult | null = null;
            let result: WriteResult;
            try {
              result = await store().write(
                `${input.taskId}: ${input.status}`,
                (state) => {
                  closed = closeTask(
                    state,
                    {
                      ...input,
                      ...(pr === undefined ? {} : { pr }),
                      ...(headAtClose === undefined
                        ? {}
                        : { ref: headAtClose }),
                      ...(supersedeTaskId === undefined
                        ? {}
                        : { supersedes: supersedeTaskId }),
                      ...(verifyToolRuns === undefined
                        ? {}
                        : { toolRuns: verifyToolRuns }),
                      ...(verifyTestResults === undefined
                        ? {}
                        : { testResults: verifyTestResults }),
                      status: input.status as CloseInput["status"],
                    },
                    scopeAtBase,
                    today(now),
                    timestamp(now),
                    nextDecisionId,
                    mergeRuleSetting,
                    alreadyMerged,
                  );
                  if (leftOut.length > 0) {
                    closed.event.note += `; left out ${leftOut
                      .map((l) => `${l.ref} (superseded by ${l.replacedBy})`)
                      .join(", ")}`;
                  }
                  if (supersedePrRef !== undefined && closed.task.pr !== null) {
                    closed.event.note += `; ${supersedePrRef} superseded by ${closed.task.pr}`;
                    if (supersedeGithubError !== undefined) {
                      closed.event.note += ` (could not close ${supersedePrRef} on GitHub: ${supersedeGithubError})`;
                    }
                  }
                  return closed.event;
                },
                step,
              );
            } catch (err) {
              if (err instanceof WriteRefusedError && merged.length > 0) {
                throw new WriteRefusedError(err.findings, merged);
              }
              if (err instanceof NotMergeableError) {
                await appendMergeRefusalLine(
                  store(),
                  err,
                  {
                    node: mergedNodeId ?? openTask?.node ?? null,
                    task: input.taskId,
                    session: input.session ?? null,
                  },
                  now(),
                );
              }
              throw err;
            }
            const done = closed!;
            if (mergeCommits.length > 0) {
              await appendMergeWatchLines(
                store(),
                mergeCommits,
                mergedNodeId!,
                input.taskId,
                input.session ?? null,
                now(),
              );
              await checkPullRequestWatches(
                mergedNodeId!,
                "pull request merged",
              );
              if (
                mergedNodeForTools !== undefined &&
                mergedStateForTools !== undefined
              ) {
                await dispatchAfterMergeToolsFor(
                  mergedStateForTools,
                  mergedNodeForTools,
                  mergeCommits,
                  input.taskId,
                );
              }
            }
            return afterWrite(
              result,
              {
                taskId: done.task.id,
                status: done.task.status,
                nodeId: done.node.id,
                nodeStage: done.node.stage,
                pr: done.task.pr,
                merged,
                leftOut,
                moved: done.moved,
                decisionsOpened: done.decisions,
                stop: done.stop,
                ...(filesOutsideFence !== undefined
                  ? { filesOutsideFence }
                  : {}),
                ...(filesInsideAcceptanceCheck !== undefined
                  ? { filesInsideAcceptanceCheck }
                  : {}),
                ...(toolRunStatuses !== undefined ? { toolRunStatuses } : {}),
                ...(done.task.toolRuns !== undefined
                  ? { toolRuns: done.task.toolRuns }
                  : {}),
                ...(done.task.testResults !== undefined
                  ? { testResults: done.task.testResults }
                  : {}),
                ...(supersedePrRef !== undefined
                  ? { supersededPullRequest: supersedePrRef }
                  : {}),
                ...(supersedeGithubError !== undefined
                  ? { supersedeGithubError }
                  : {}),
              },
              input.session,
              idempotencyFor("task_close", input.idempotencyKey, argsHash),
            );
          },
        ).catch(async (err) => {
          // Most refusals throw (`NotFoundError`, caught only by
          // `run`'s own outer catch below); a few return `toolError`
          // inline instead. `.catch` here, rather than a `try` around
          // the whole body, records the symptom (P5-N113, criterion
          // 6) for the thrown kind without reaching past this call's
          // own result to do it, then lets `run` answer exactly the
          // refusal it always has.
          await recordRefusedTaskClose(input.taskId, describeError(err));
          // `close-refused` (P5-N101, child 4, "Rework and refusals"):
          // every other refusal of this close, mirroring the symptom
          // above with its own event — a merge refusal already has
          // one (`appendMergeRefusalLine`, inside the trial above), so
          // this never fires for it, the two mutually exclusive
          // outcomes of the same throw.
          if (!(err instanceof NotMergeableError)) {
            await appendCloseRefusedLine(
              store(),
              {
                task: input.taskId,
                node: null,
                session: input.session ?? null,
                reason: describeError(err),
              },
              now(),
            );
          }
          throw err;
        });
        if (result.isError) {
          await recordRefusedTaskClose(
            input.taskId,
            result.content[0]?.text ?? "refused",
          );
          await appendCloseRefusedLine(
            store(),
            {
              task: input.taskId,
              node: null,
              session: input.session ?? null,
              reason: result.content[0]?.text ?? "refused",
            },
            now(),
          );
        }
        return result;
      }),
  );

  server.registerTool(
    "task_progress",
    {
      title: "A progress report",
      description:
        "Records one progress report on an open task (P2-N271): the task, the " +
        "calling session, a note of what is happening and what may be blocking " +
        "it, and an optional ETA in whole minutes from now. Replaces the task's " +
        "`lastUpdate` whole and moves its deadline. A report sent within " +
        "`minReportMinutes` of the last one is accepted and commits nothing, " +
        "answering `recorded: false`, the deadline as it stands, and " +
        "`nextReportAt`. Refused when there is no such task, when it is not " +
        "open (naming its status, and, where it closed stale, the deadline it " +
        "passed and when), or when the task's own session differs from the " +
        "caller's, naming both.",
      inputSchema: {
        taskId: z.string().regex(/^T\d{3,}$/),
        session: z
          .string()
          .min(1)
          .describe(
            "The task's own calling session: required and non-empty, unlike " +
              "every other tool's `session` — a report whose writer is unknown " +
              "is no liveness signal.",
          ),
        note: z
          .string()
          .min(1)
          .max(TASK_PROGRESS_NOTE_MAX_CHARS)
          .describe(
            "What is happening and what may be blocking it, at most " +
              `${TASK_PROGRESS_NOTE_MAX_CHARS} characters.`,
          ),
        etaMinutes: z
          .number()
          .int()
          .min(1)
          .max(1440)
          .optional()
          .describe(
            "An ETA in whole minutes from now. Never pushes the task past " +
              "its 24-hour limit, which stays absolute (D653); the answer " +
              "says so when it was cut back.",
          ),
        idempotencyKey: idempotencyField,
      },
    },
    async (input) =>
      run(() =>
        withIdempotency(
          "task_progress",
          input.idempotencyKey,
          input,
          async (argsHash) => {
            const read = await store().read();
            if (read.state === null) {
              return toolError(
                `orchestration/state.json at ${read.sha} does not validate:\n${findingsText(read.findings)}`,
              );
            }
            const existing = read.state.tasks.find(
              (t) => t.id === input.taskId,
            );
            if (!existing) {
              throw new NotFoundError(`no task ${input.taskId}`);
            }
            if (existing.status !== "open") {
              throw new NotFoundError(notOpenTaskMessage(existing));
            }
            if (
              existing.session !== null &&
              existing.session !== input.session
            ) {
              throw new NotFoundError(
                `task ${existing.id}'s session is ${JSON.stringify(existing.session)}, ` +
                  `not ${JSON.stringify(input.session)}: a progress report must come ` +
                  "from the task's own session.",
              );
            }

            const settings = parseTaskLivenessSettings(
              await store().readSettingsAt(read.sha),
            );
            const journalText = await store().readJournalAt(read.sha);
            const lastWriteByTask = lastStateWriteTimestampsByTask(journalText);
            const node = read.state.nodes.find((n) => n.id === existing.node);

            // The no-op (specification §6): a report within
            // `minReportMinutes` of the last one commits nothing — a
            // refusal would stop the session, and the deadline it holds
            // is already fresh.
            if (existing.lastUpdate !== undefined) {
              const minutesSince =
                (now().getTime() - new Date(existing.lastUpdate.at).getTime()) /
                60_000;
              if (minutesSince < settings.minReportMinutes) {
                const deadline = taskDeadline(
                  existing,
                  node,
                  lastWriteByTask,
                  settings,
                );
                return ok({
                  task: existing.id,
                  recorded: false,
                  at: existing.lastUpdate.at,
                  note: existing.lastUpdate.note,
                  etaAt: existing.lastUpdate.etaAt,
                  deadline,
                  nextReportAt: plusMinutes(
                    existing.lastUpdate.at,
                    settings.minReportMinutes,
                  ),
                });
              }
            }

            const ts = timestamp(now);
            const etaAt =
              input.etaMinutes !== undefined
                ? plusMinutes(ts, input.etaMinutes)
                : null;
            let deadline: Deadline | null = null;

            const result = await store().write(
              `${input.taskId}: progress reported`,
              (state) => {
                const t = state.tasks.find((x) => x.id === input.taskId)!;
                t.lastUpdate = { at: ts, note: input.note, etaAt };
                deadline = taskDeadline(
                  t,
                  state.nodes.find((n) => n.id === t.node),
                  lastWriteByTask,
                  settings,
                );
                return {
                  task: t.id,
                  node: t.node,
                  session: input.session,
                  note: `task_progress ${t.id}: ${input.note}`,
                };
              },
            );

            // D653: an ETA never pushes the task past its 24-hour cap —
            // absent for a task with no `opened` (none here, since the
            // task is open), named so `task_progress`'s own answer says
            // when (criterion 10).
            const capAt =
              existing.opened !== null
                ? plusMinutes(existing.opened, TASK_TIME_LIMIT_HOURS * 60)
                : null;
            const cappedAt24Hours =
              etaAt !== null && capAt !== null && etaAt > capAt
                ? `The 24-hour limit still closes this task at ${capAt}.`
                : undefined;

            return afterWrite(
              result,
              {
                task: existing.id,
                recorded: true,
                at: ts,
                note: input.note,
                etaAt,
                deadline,
                ...(cappedAt24Hours !== undefined ? { cappedAt24Hours } : {}),
              },
              input.session,
              idempotencyFor("task_progress", input.idempotencyKey, argsHash),
            );
          },
        ),
      ),
  );

  /** At most this many nodes `merge_rule_check` examines a pass
   * (P6-N008, "The notice"), as `MERGE_WATCH_READ_CAP` bounds the
   * merge watch's own. */
  const MERGE_RULE_CHECK_CAP = 10;

  /** The check node holding `nodeId` gated, when it carries one. */
  const gatedCheckOf = (state: State, nodeId: string): Node | undefined =>
    state.nodes.find(
      (c) =>
        c.parent === nodeId && c.kind === "check" && c.hold?.kind === "gated",
    );

  /** The work nodes held for the merge rule (P6-N008, "The notice"):
   * `verifying`, with a check child held `gated`, whose effective
   * rule is `owner-approves` — whether or not a parked decision also
   * holds the same check node. Oldest hold first, read from the last
   * closed `verify` task on the check node. */
  const heldForMergeRule = (state: State, setting: MergeRule): Node[] =>
    state.nodes
      .filter(
        (n) =>
          n.kind === "work" &&
          n.stage === "verifying" &&
          effectiveMergeRule(n, setting) === "owner-approves" &&
          gatedCheckOf(state, n.id) !== undefined,
      )
      .map((n) => {
        const check = gatedCheckOf(state, n.id)!;
        const closedTimes = state.tasks
          .filter((t) => t.node === check.id && t.closed !== null)
          .map((t) => t.closed!)
          .sort();
        return {
          node: n,
          heldSince: closedTimes[closedTimes.length - 1] ?? "",
        };
      })
      .sort((a, b) => (a.heldSince < b.heldSince ? -1 : 1))
      .map((x) => x.node);

  server.registerTool(
    "merge_rule_check",
    {
      title: "Notice a hand merge",
      description:
        "For each node held for the merge rule, oldest hold first and at " +
        "most ten a pass, reads its pull requests through the App and " +
        "finishes it — lifts the hold, marks the check node and the node " +
        "done with the date, and climbs, one commit per node finished — " +
        "when every one of them answers merged. A held node with no pull " +
        "request, one with some unmerged, one whose pull request was " +
        "closed unmerged, or one also held by a parked decision stays " +
        "held, its reason unchanged. A no-op where none is held. Meant " +
        "for the triager's hourly Schedule-triggered run (D441).",
      inputSchema: { session: sessionField },
    },
    async (input) =>
      run(async () => {
        const read0 = await store().read();
        if (read0.state === null) {
          return toolError(
            `orchestration/state.json at ${read0.sha} does not validate:\n${findingsText(read0.findings)}`,
          );
        }
        const setting = await readMergeRuleSettingAt(read0.sha);
        const candidateIds = heldForMergeRule(read0.state, setting)
          .slice(0, MERGE_RULE_CHECK_CAP)
          .map((n) => n.id);
        const finished: string[] = [];
        const stillHeld: string[] = [];
        for (const nodeId of candidateIds) {
          const read = await store().read();
          if (read.state === null) break;
          const node = read.state.nodes.find((n) => n.id === nodeId);
          if (!node || node.stage !== "verifying") continue;
          // A parked decision on the same node also defers it: the
          // move runs only when neither cause remains (criterion 9),
          // and decision_close is the one path that clears that one.
          if (openParkedDecisions(read.state, nodeId).length > 0) {
            stillHeld.push(nodeId);
            continue;
          }
          const refs = mergeSetOf(read.state, nodeId);
          let allMerged = refs.length > 0;
          for (const ref of refs) {
            // F7: reads each ref's own state directly, never
            // `ensureMerged`, which throws on one closed unmerged
            // rather than leaving it held.
            if (!(await pullRequests().get(ref)).merged) {
              allMerged = false;
              break;
            }
          }
          if (!allMerged) {
            stillHeld.push(nodeId);
            continue;
          }
          let moved: string[] = [];
          const result = await store().write(
            `${nodeId}: merge rule finished, hand merge noticed`,
            (state) => {
              const n = state.nodes.find((x) => x.id === nodeId)!;
              const check = gatedCheckOf(state, n.id);
              if (check) check.hold = null;
              moved = completeNode(state, n, today(now));
              return {
                task: null,
                node: n.id,
                session: input.session ?? null,
                note: `merge_rule_check ${n.id}: hand merge noticed (${moved.join("; ")})`,
              };
            },
          );
          await afterWrite(result, {}, input.session);
          await appendMergeRuleFinishedLine(
            store(),
            nodeId,
            "owner-approves",
            "hand-merge",
            now(),
          );
          finished.push(nodeId);
        }
        return ok({ finished, stillHeld });
      }),
  );

  server.registerTool(
    "review_due_check",
    {
      title: "Add the weekly improvement review when it is due",
      description:
        "A review is due seven days after the last one closed (improve." +
        "reviewIntervalDays), or at once when an open improvement entry's " +
        "place stopped a task. When due and improve.reviewParent names a " +
        "node, adds one review node under it — specified, nextStep: " +
        "execute, its criteria already set — unless one already stands " +
        "open there, which this answers instead of a second one. Absent " +
        "reviewParent, a due review adds no node; this answer says so " +
        "(reviewParentMissing), naming the project in a warning. Needs no " +
        "open task and no ownerInstruction: the service's own act, as " +
        "merge_rule_check is. Meant for the triager's hourly " +
        "Schedule-triggered run.",
      inputSchema: { session: sessionField },
    },
    async (input) =>
      run(async () => {
        const read = await store().read();
        if (read.state === null) {
          return toolError(
            `orchestration/state.json at ${read.sha} does not validate:\n${findingsText(read.findings)}`,
          );
        }
        const settings = await improveSettings();
        const decision = reviewDue(read.state, settings, timestamp(now));
        if (!decision.due) {
          return ok({ due: false, node: null, reason: decision.reason });
        }
        if (decision.existingOpenNode !== null) {
          return ok({
            due: true,
            node: decision.existingOpenNode,
            nodeCreated: false,
            reason: decision.reason,
          });
        }
        if (settings.reviewParent === null) {
          const { owner, repo } = requireProject();
          console.warn(
            `review due (${decision.reason}) but improve.reviewParent is not set for ${owner}/${repo}`,
          );
          return ok({
            due: true,
            node: null,
            nodeCreated: false,
            reviewParentMissing: true,
            reason: decision.reason,
          });
        }
        let nodeId = "";
        const result = await store().write(
          "review due: review node added",
          (state) => {
            const added = addNode(
              state,
              reviewNodeInput(settings.reviewParent!, input.session),
              timestamp(now),
            );
            nodeId = added.node.id;
            return added.event;
          },
        );
        return afterWrite(
          result,
          {
            due: true,
            node: nodeId,
            nodeCreated: true,
            reason: decision.reason,
          },
          input.session,
        );
      }),
  );

  server.registerTool(
    "improvement_close",
    {
      title: "Close an improvement entry",
      description:
        "Drops one open improvement entry from the state file, its " +
        "record kept in the journal line this writes rather than the " +
        "state file from then on (P5-N101, child 6, criterion 7): the " +
        "review that read it closes each entry it covered, whether or " +
        "not it became a node. Refused, naming the entry, when it is not " +
        "open. Refused without the open task it names, unless it carries " +
        "ownerInstruction.",
      inputSchema: {
        entryId: z
          .string()
          .regex(/^IE-\d+$/, "an improvement entry identifier, IE-<n>"),
        reason: z
          .string()
          .min(1)
          .describe(
            "Why it is closed now; goes in the commit and the journal.",
          ),
        ...authorityFields,
        session: sessionField,
        idempotencyKey: idempotencyField,
      },
    },
    async (input) =>
      run(() =>
        withIdempotency(
          "improvement_close",
          input.idempotencyKey,
          input,
          async (argsHash) => {
            let entryId: string | undefined;
            const result = await guardedWrite(
              input,
              `improvement entry ${input.entryId} closed`,
              (state) => {
                const closed = closeImprovementEntry(state, {
                  entryId: input.entryId,
                  reason: input.reason,
                  session: input.session,
                });
                entryId = closed.entry.id;
                return closed.event;
              },
            );
            return afterWrite(
              result,
              { entry: entryId },
              input.session,
              idempotencyFor(
                "improvement_close",
                input.idempotencyKey,
                argsHash,
              ),
            );
          },
        ),
      ),
  );

  server.registerTool(
    "task_cost",
    {
      title: "Record a task's cost",
      description:
        "Records a task's measured cost: tokens by type and the model. Called by " +
        "the repository's hook when task_close returns, or by a headless runner " +
        "with its run's result; a session does not call it with estimates. A " +
        "later record replaces an earlier one. " +
        WARNINGS_NOTE,
      inputSchema: {
        taskId: z.string().regex(/^T\d{3,}$/),
        tokensIn: z.number().int().nonnegative(),
        tokensOut: z.number().int().nonnegative(),
        cacheRead: z.number().int().nonnegative().optional(),
        cacheWrite: z.number().int().nonnegative().optional(),
        model: z.string().min(1).optional(),
        source: z.enum(COST_SOURCES),
        session: sessionField,
        idempotencyKey: idempotencyField,
      },
    },
    async (input) =>
      run(() =>
        withIdempotency(
          "task_cost",
          input.idempotencyKey,
          input,
          async (argsHash) => {
            const result = await store().write(
              `${input.taskId}: cost recorded`,
              (state) => recordCost(state, input).event,
            );
            const final = writeResult(result, { taskId: input.taskId });
            await recordIdempotentResult(
              idempotencyFor("task_cost", input.idempotencyKey, argsHash),
              final,
            );
            return final;
          },
        ),
      ),
  );

  server.registerTool(
    "highlights_set",
    {
      title: "Set the highlights",
      description:
        "Replaces the project's highlights: the most recent short account of how " +
        `the project is progressing, shown at the top of the view (at most ${HIGHLIGHTS_MAX_CHARS} ` +
        "characters). Stored with the time and the session that wrote it; a later " +
        "call replaces the previous one, and the journal keeps each. Needs no open " +
        "task and no ownerInstruction, and changes nothing else.",
      inputSchema: {
        text: z.string().min(1).max(HIGHLIGHTS_MAX_CHARS),
        session: z
          .string()
          .min(1)
          .describe(
            "Who is writing: the session's own name, recorded in the journal and shown in the panel.",
          ),
      },
    },
    async (input) =>
      run(async () => {
        const result = await store().write(
          "highlights set",
          (state, { baseSha }) =>
            setHighlights(state, input, timestamp(now), baseSha).event,
        );
        return writeResult(result, {});
      }),
  );

  /** Copies an entry marked `about: "orchestrator"` into
   * `improve.orchestratorProject`'s own list (P5-N101, child 10,
   * criterion 16): a second, best-effort commit in a different
   * project's repository, after `improvement_add`'s own write already
   * committed this project's own entry. Never lets a failure here turn
   * a successful `improvement_add` into a tool error — the same
   * guarantee `recordBareFireSymptoms` and `recordRefusedTaskClose`
   * give the write they follow. A no-op when `orchestratorProject` is
   * absent or malformed, or names this project itself: there is
   * nowhere else to copy to. */
  const routeAboutOrchestrator = async (
    entryId: string,
    text: string,
    source: (typeof IMPROVEMENT_SOURCES)[number],
    session: string,
  ): Promise<void> => {
    let target: ReturnType<typeof parseProjectId> = null;
    try {
      const settings = await improveSettings();
      if (settings.orchestratorProject === null) return;
      target = parseProjectId(settings.orchestratorProject);
      if (!target) return;
      const here = requireProject();
      if (projectId(target) === projectId(here)) return;
      await otherProjectStore(target).write(
        `improvement entry routed from ${projectId(here)} (${entryId})`,
        (state) =>
          addImprovementEntry(
            state,
            {
              place: { tool: projectId(here) },
              text,
              source,
              session,
              about: "orchestrator",
              from: { project: projectId(here), entry: entryId },
            },
            timestamp(now),
          ).event,
      );
    } catch (err) {
      await recordServiceError(
        target
          ? (message, buildLine) =>
              otherProjectStore(target!).appendJournalLine(message, buildLine)
          : undefined,
        "improvement-entry-routing",
        err,
        target ? { project: projectId(target) } : {},
      );
    }
  };

  server.registerTool(
    "improvement_add",
    {
      title: "Add an improvement entry",
      description:
        "Writes one entry to the project's improvement list and commits: " +
        "friction the owner saw on a node (the view's own notice control), " +
        "a session's own account at task_close (faults), or the service's " +
        "own symptom. Declared as highlights_set is: needs no open task " +
        "and no ownerInstruction, and changes nothing else — it adds and " +
        'changes no node, task or decision. Marked about: "orchestrator", ' +
        "the entry is also copied into improve.orchestratorProject's own " +
        "list, naming this project and the entry it came from; absent, it " +
        "reads as this project's own and stays only here.",
      inputSchema: {
        place: improvementPlaceSchema.describe(
          "Where the friction was seen: exactly one of node, decision, " +
            "task, page or tool.",
        ),
        text: z.string().min(1).max(IMPROVEMENT_TEXT_MAX_CHARS),
        source: z.enum(IMPROVEMENT_SOURCES),
        session: z
          .string()
          .min(1)
          .describe(
            "Who is writing: the session's own name, recorded in the " +
              "journal and stored as the entry's by.",
          ),
        about: improvementAboutSchema
          .optional()
          .describe(
            'What the entry concerns. "orchestrator" copies it into ' +
              "improve.orchestratorProject's own list too; absent reads " +
              "as this project's own product.",
          ),
        flow: flowIdField
          .optional()
          .describe(
            "The flow this entry is a departure of, when it is one: a " +
              "departure the service cannot see for itself (a session's " +
              "reading, the owner's searching), counted against that " +
              "flow's adherence. Refused, naming the id, when no such " +
              "flow is set.",
          ),
        idempotencyKey: idempotencyField,
      },
    },
    async (input) =>
      run(() =>
        withIdempotency(
          "improvement_add",
          input.idempotencyKey,
          input,
          async (argsHash) => {
            let entryId: string | undefined;
            const result = await store().write("improvement add", (state) => {
              const added = addImprovementEntry(
                state,
                {
                  place: input.place,
                  text: input.text,
                  source: input.source,
                  session: input.session,
                  ...(input.about !== undefined ? { about: input.about } : {}),
                  ...(input.flow !== undefined ? { flow: input.flow } : {}),
                },
                timestamp(now),
              );
              entryId = added.entry.id;
              return added.event;
            });
            if (entryId !== undefined && input.about === "orchestrator") {
              await routeAboutOrchestrator(
                entryId,
                input.text,
                input.source,
                input.session,
              );
            }
            return afterWrite(
              result,
              { entry: entryId },
              input.session,
              idempotencyFor("improvement_add", input.idempotencyKey, argsHash),
            );
          },
        ),
      ),
  );

  server.registerTool(
    "improvement_group",
    {
      title: "Group improvement entries by cause",
      description:
        "Groups open improvement entries under one cause — a slug with a " +
        "one-line reason, worked out by the calling session, never by " +
        "this service (CLAUDE.md, Conventions: no model inference here). " +
        "Once a cause has two or more open entries, or one whose place " +
        "stopped a task, it gets exactly one proposed node — identified, " +
        "start: approve, under improve.causeParent — reusing the node an " +
        "earlier call already proposed for the same cause; absent " +
        "causeParent, no node is proposed and the answer says so " +
        "(causeParentMissing). A task-stopping entry also answers " +
        "reviewDueNow and appends a review-due journal line. Refuses " +
        "naming the entry when one is not open, or is already grouped " +
        "under a different cause. Needs no open task and no " +
        "ownerInstruction: the service's own act on its own list, as " +
        "improvement_add is. Meant for the triager's own hourly " +
        "Schedule-triggered session.",
      inputSchema: {
        entryIds: z
          .array(
            z
              .string()
              .regex(/^IE-\d+$/, "an improvement entry identifier, IE-<n>"),
          )
          .min(1)
          .describe(
            "The open entries the triager read the same way this hour.",
          ),
        cause: z
          .string()
          .regex(IMPROVEMENT_CAUSE, "a cause slug, lowercase and hyphenated"),
        reason: z.string().min(1).max(IMPROVEMENT_CAUSE_REASON_MAX_CHARS),
        session: z
          .string()
          .min(1)
          .describe(
            "Who is writing: the session's own name, recorded in the journal.",
          ),
        idempotencyKey: idempotencyField,
      },
    },
    async (input) =>
      run(() =>
        withIdempotency(
          "improvement_group",
          input.idempotencyKey,
          input,
          async (argsHash) => {
            const settings = await improveSettings();
            let groupResult: ImprovementGroupResult | undefined;
            const result = await store().write("improvement group", (state) => {
              const grouped = groupImprovementEntries(state, {
                entryIds: input.entryIds,
                cause: input.cause,
                reason: input.reason,
                causeParent: settings.causeParent,
                session: input.session,
                addedAt: timestamp(now),
              });
              groupResult = grouped.result;
              return grouped.event;
            });
            if (groupResult!.reviewDueNow) {
              try {
                await store().appendJournalLine(
                  `review due now: ${groupResult!.cause}`,
                  () =>
                    JSON.stringify({
                      ts: timestamp(now),
                      event: "review-due",
                      cause: groupResult!.cause,
                      node: groupResult!.node,
                      entries: groupResult!.entries,
                    }),
                );
              } catch (err) {
                await recordServiceError(
                  (message, buildLine) =>
                    store().appendJournalLine(message, buildLine),
                  "review-due-append",
                  err,
                  { node: groupResult!.node },
                );
              }
            }
            return afterWrite(
              result,
              { ...groupResult },
              input.session,
              idempotencyFor(
                "improvement_group",
                input.idempotencyKey,
                argsHash,
              ),
            );
          },
        ),
      ),
  );

  server.registerTool(
    "node_add",
    {
      title: "Add a node",
      description:
        "Adds a node with the next identifier in its plan line, as a child of a " +
        "parent or as a root of a named line, and commits. Planning and breaking " +
        "down add nodes this way. " +
        WARNINGS_NOTE,
      inputSchema: {
        parentId: nodeId.nullable(),
        line: z
          .string()
          .regex(/^P\d+$/)
          .optional()
          .describe("The plan line of a root node, such as P5."),
        title: z.string().min(1),
        outcome: z.string().min(1).nullable(),
        repository: z
          .string()
          .regex(/^[\w.-]+\/[\w.-]+$/, "owner/name")
          .nullable()
          .optional()
          .describe(
            "The repository the node's work is claimed from, owner/name, " +
              "or null for the project's coordinating repository. Use it " +
              "for a child whose work is in another repository than its " +
              "parent's. When absent, a child takes its parent's " +
              "repository and a root takes the project's.",
          ),
        after: z.array(nodeId).optional(),
        docs: z
          .object({
            plan: z.string().min(1).nullable(),
            spec: z.string().min(1).nullable(),
          })
          .optional(),
        stage: z.enum(["identified", "planned", "specified"]).optional(),
        start: z.enum(["auto", "approve"]).optional(),
        note: z.string().optional(),
        fence: z
          .string()
          .regex(FENCE_NAME)
          .nullable()
          .optional()
          .describe(
            "The fence this node's work is checked against, by name. Refused " +
              "when the name is not in the registry, or its resolved roles omit " +
              "implementer. For a break down step entering a child specified " +
              "with its fence already set.",
          ),
        acceptanceCheck: nodeSchema.shape.acceptanceCheck.describe(
          "The node's acceptance check — paths and a command — for a break " +
            "down step entering a child with one already set. Refused, " +
            "naming the path and the fence entry, unless every path is " +
            "provably disjoint from `fence`.",
        ),
        criteria: nodeSchema.shape.criteria.describe(
          "The node's criteria, by id and text, for a break down step " +
            "entering a child with its criteria already set.",
        ),
        questions: nodeSchema.shape.questions.describe(
          "The node's questions, 1 to 10 strings, for a break down step " +
            "entering a child with its questions already set.",
        ),
        tools: nodeSchema.shape.tools.describe(
          "The node's custom tools, by the three points (beforeClose, " +
            "atVerify, afterMerge), for a break down step entering a child " +
            "with its tools already set.",
        ),
        budget: nodeSchema.shape.budget.describe(
          "The run's stop condition. Refused with a budgeted ancestor, naming it.",
        ),
        mergeRule: nodeSchema.shape.mergeRule.describe(
          "The node's own merge rule, past the project's setting. A task alone may only set owner-approves; on-green needs the owner's instruction or the view.",
        ),
        ...authorityFields,
        session: sessionField,
        idempotencyKey: idempotencyField,
      },
    },
    async (input) =>
      run(() =>
        withIdempotency(
          "node_add",
          input.idempotencyKey,
          input,
          async (argsHash) => {
            if (
              input.stage === "specified" &&
              (input.fence ?? null) === null &&
              (await isFenceRequired())
            ) {
              return toolError(
                "refused: orchestration/orchestrator.json's fenceRequired is " +
                  "true; a node cannot enter specified without a fence. " +
                  "Nothing was committed.",
              );
            }
            let id = "";
            const result = await guardedWrite(
              input,
              `${input.parentId ?? input.line ?? "plan"}: node added`,
              (state) => {
                const added = addNode(state, input, timestamp(now));
                id = added.node.id;
                return added.event;
              },
            );
            return afterWrite(
              result,
              { nodeId: id },
              input.session,
              idempotencyFor("node_add", input.idempotencyKey, argsHash),
            );
          },
        ),
      ),
  );

  server.registerTool(
    "node_remove",
    {
      title: "Remove an obsolete node",
      description:
        "Removes an obsolete node with everything below it, their tasks and " +
        "their decisions, and commits; git keeps the history. A node that waited " +
        "for a removed one no longer does. Refused while a task is open under it. " +
        "Refused while a descendant is done unless every one is named in " +
        "`confirmDone`: a done node contributed an outcome, so it is never " +
        "removed unseen. The answer always lists every node removed, done or " +
        "not. For work that will resume, hold or park the node instead. " +
        "`warnings` answers, in full, the check's warnings about the removed " +
        "node's parent and its remaining descendants; `warningsOmitted`, when " +
        "there are some, counts the rest and names each by subject — read one " +
        "in full with `plan_read`'s `problems`.",
      inputSchema: {
        nodeId,
        reason: z
          .string()
          .min(1)
          .describe(
            "Why the node is obsolete; goes in the commit and the journal.",
          ),
        confirmDone: z
          .array(nodeId)
          .optional()
          .describe(
            "Identifiers of done descendants seen and still to be removed. " +
              "Required to cover every done descendant, or the removal is " +
              "refused and nothing commits.",
          ),
        ...authorityFields,
        session: sessionField,
        idempotencyKey: idempotencyField,
      },
    },
    async (input) =>
      run(() =>
        withIdempotency(
          "node_remove",
          input.idempotencyKey,
          input,
          async (argsHash) => {
            let removed: RemoveResult | null = null;
            const result = await guardedWrite(
              input,
              `${input.nodeId} removed: ${input.reason}`,
              (state) => {
                removed = removeNode(state, input);
                return removed.event;
              },
            );
            const done = removed!;
            return afterWrite(
              result,
              {
                removed: done.nodes,
                tasks: done.tasks,
                decisions: done.decisions,
                unlinked: done.unlinked,
                moved: done.moved,
              },
              input.session,
              idempotencyFor("node_remove", input.idempotencyKey, argsHash),
            );
          },
        ),
      ),
  );

  server.registerTool(
    "fence_add",
    {
      title: "Add a fence",
      description:
        "Adds a named fence to the registry and commits: a root fence, its " +
        "patterns approved now, or a derived fence narrower than its parent by " +
        "construction and needing no approval. A name already in the registry " +
        "is refused, naming it; nothing removes a key. Adding a root fence is " +
        "refused unless the write carries `ownerInstruction` or `approvedBy` " +
        "naming a closed decision. The pattern syntax, the admission rule and " +
        "the roles subset are the state's own invariants: a write that fails " +
        "one is refused, naming it, with nothing committed. " +
        WARNINGS_NOTE,
      inputSchema: {
        name: z
          .string()
          .regex(FENCE_NAME, "a fence name, ^[a-z0-9][a-z0-9-]{1,47}$"),
        patterns: z
          .array(z.string().min(1))
          .max(100)
          .optional()
          .describe(
            "A root fence's patterns, 1 to 100 — each may start with ! to " +
              "exclude. Omit for a derived fence.",
          ),
        derivesFrom: z
          .string()
          .regex(FENCE_NAME)
          .nullable()
          .optional()
          .describe(
            "Another fence's name, for a derived fence; null or omitted for a " +
              "root fence.",
          ),
        select: z
          .array(z.string().min(1))
          .max(100)
          .optional()
          .describe(
            "A derived fence's narrower include list, each entry admitted by " +
              "the parent's include set. Omit to inherit the parent's.",
          ),
        exclude: z
          .array(z.string().min(1))
          .max(100)
          .optional()
          .describe(
            "A derived fence's own excluding patterns, appended to the " +
              "parent's.",
          ),
        roles: z
          .array(z.enum(FENCE_ROLES))
          .min(1)
          .optional()
          .describe(
            "A non-empty subset of planner, implementer, reviewer. Omitted, a " +
              "derived fence inherits its parent's and a root fence allows " +
              "every role.",
          ),
        note: z.string().min(1).nullable().optional(),
        approvedBy: decisionIdField
          .optional()
          .describe(
            "A closed decision's identifier approving a root fence, beside " +
              "ownerInstruction.",
          ),
        ...authorityFields,
        session: sessionField,
        idempotencyKey: idempotencyField,
      },
    },
    async (input) =>
      run(() =>
        withIdempotency(
          "fence_add",
          input.idempotencyKey,
          input,
          async (argsHash) => {
            let name = "";
            let fence: unknown;
            const result = await guardedWrite(
              input,
              `fence ${input.name} added`,
              (state) => {
                const added = addFence(state, input);
                name = input.name;
                fence = added.fence;
                return added.event;
              },
            );
            return afterWrite(
              result,
              { name, fence },
              input.session,
              idempotencyFor("fence_add", input.idempotencyKey, argsHash),
            );
          },
        ),
      ),
  );

  server.registerTool(
    "line_set",
    {
      title: "Set a plan line's name and purpose",
      description:
        "Sets one plan line's name and purpose, or replaces them, and commits: " +
        "unlike a fence's name, a line's words are not fixed for the file's " +
        "life, since the owner may amend one. Shown above that line's roots by " +
        "docs/plan.md's rendering and the view's node tree. Refused, naming the " +
        "line, when no node's identifier is in it: a key is never made for a " +
        "line that does not exist. Refused without the open task it names, " +
        "unless it carries ownerInstruction. " +
        WARNINGS_NOTE,
      inputSchema: {
        line: z
          .string()
          .regex(LINE_ID, "a plan line, P<n>")
          .describe("The plan line, such as P5."),
        name: lineSchema.shape.name.describe(
          "The line's name in the owner's own words: at least two words, at " +
            "most 80 characters.",
        ),
        purpose: lineSchema.shape.purpose.describe(
          "One sentence saying what the thread is for, 1 to 240 characters.",
        ),
        reason: z
          .string()
          .min(1)
          .describe(
            "Why, in one sentence; goes in the commit and the journal.",
          ),
        ...authorityFields,
        session: sessionField,
        idempotencyKey: idempotencyField,
      },
    },
    async (input) =>
      run(() =>
        withIdempotency(
          "line_set",
          input.idempotencyKey,
          input,
          async (argsHash) => {
            let line: unknown;
            const result = await guardedWrite(
              input,
              `line ${input.line} set`,
              (state) => {
                const set = setLine(state, input);
                line = set.line;
                return set.event;
              },
            );
            return afterWrite(
              result,
              { line: input.line, entry: line },
              input.session,
              idempotencyFor("line_set", input.idempotencyKey, argsHash),
            );
          },
        ),
      ),
  );

  server.registerTool(
    "line_order_set",
    {
      title: "Set the order the plan lines are shown in",
      description:
        "Sets the whole order the lines are shown in docs/plan.md's rendering " +
        "and the view's node tree, replacing whatever order stood before, and " +
        "commits. A line this list omits is shown after every line it names, " +
        "in ascending numeric order among the omitted; with no lineOrder ever " +
        "set, every line sorts in ascending numeric order. The order changes " +
        "only by this call: a node being added, finished or re-read never " +
        "reorders it. `reason` should say what made the order change before. " +
        "Refused without the open task it names, unless it carries " +
        "ownerInstruction. " +
        WARNINGS_NOTE,
      inputSchema: {
        order: lineOrderField.describe(
          "The lines' new order, each a plan line such as P5, no duplicate. " +
            "A line this list omits sorts after every line it names.",
        ),
        reason: z
          .string()
          .min(1)
          .describe(
            "Why, and what made the order change before; goes in the commit " +
              "and the journal.",
          ),
        ...authorityFields,
        session: sessionField,
        idempotencyKey: idempotencyField,
      },
    },
    async (input) =>
      run(() =>
        withIdempotency(
          "line_order_set",
          input.idempotencyKey,
          input,
          async (argsHash) => {
            let order: unknown;
            const result = await guardedWrite(
              input,
              "line order set",
              (state) => {
                const set = setLineOrder(state, input);
                order = set.order;
                return set.event;
              },
            );
            return afterWrite(
              result,
              { order },
              input.session,
              idempotencyFor("line_order_set", input.idempotencyKey, argsHash),
            );
          },
        ),
      ),
  );

  server.registerTool(
    "flow_set",
    {
      title: "Set a flow's name, ordered steps and bounds",
      description:
        "Sets one flow's record, or replaces it: a name, ordered steps, and the " +
        "bounds (maxSteps, maxMinutes, needsAtHand) a run of it is read against " +
        "(P5-N101, child 7, criterion 14). The service's own run detection " +
        "reads only a fixed, small set of flow ids; flows_read and the flows " +
        "page answer any other id with a reason instead of a figure, never " +
        "guessing from the steps' own text. Refused without the open task it " +
        "names, unless it carries ownerInstruction. " +
        WARNINGS_NOTE,
      inputSchema: {
        flowId: flowIdField.describe(
          "The flow's own id, lowercase and hyphenated, such as decision-answered.",
        ),
        name: z
          .string()
          .min(1)
          .max(80)
          .describe(
            "The flow's name in the owner's own words: at least two words, at " +
              "most 80 characters.",
          ),
        steps: z
          .array(z.string().min(1).max(80))
          .min(1)
          .max(FLOW_STEPS_MAX)
          .describe("The flow's ordered steps, in the owner's own words."),
        bounds: flowBoundsSchema.describe(
          "maxSteps, maxMinutes, and needsAtHand: what the actor must have " +
            "without searching for it.",
        ),
        reason: z
          .string()
          .min(1)
          .describe(
            "Why, in one sentence; goes in the commit and the journal.",
          ),
        ...authorityFields,
        session: sessionField,
        idempotencyKey: idempotencyField,
      },
    },
    async (input) =>
      run(() =>
        withIdempotency(
          "flow_set",
          input.idempotencyKey,
          input,
          async (argsHash) => {
            let flow: unknown;
            const result = await guardedWrite(
              input,
              `flow ${input.flowId} set`,
              (state) => {
                const set = setFlow(state, input);
                flow = set.flow;
                return set.event;
              },
            );
            return afterWrite(
              result,
              { flowId: input.flowId, flow },
              input.session,
              idempotencyFor("flow_set", input.idempotencyKey, argsHash),
            );
          },
        ),
      ),
  );

  server.registerTool(
    "decision_open",
    {
      title: "Open a decision",
      description:
        "Records a question for the owner on a node, or on the project, with its " +
        "options and default, and commits. The view shows it under its node. " +
        "With `replaces`, the identifier of one closed decision, this one is " +
        "opened on that decision's own node unless `nodeId` is given, and carries " +
        "its question unless `question` is given; refused if that decision is " +
        "still open or is already replaced, naming the one that governs. Neither " +
        "decision's other fields change now — the old one is marked `replacedBy` " +
        "only when this one closes (P2-N129). Nothing here computes what depended " +
        "on the old decision's answer — which nodes, tasks or other decisions " +
        "cited it; that is P3-N028's work, not this tool's. With `summary`, the " +
        "node panel's open-decisions list shows it; without one, the question's " +
        "own first sentence, cut at the same 200-character bound (P5-N051). " +
        WARNINGS_NOTE +
        " On a project decision (`nodeId` null), every warning is counted: there " +
        "is no node to answer in full.",
      inputSchema: {
        nodeId: nodeId
          .nullable()
          .optional()
          .describe(
            "The node, or null for a project decision. Defaults to the " +
              "replaced decision's own node when `replaces` is given.",
          ),
        question: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Required unless `replaces` is given, whose question this " +
              "inherits by default.",
          ),
        summary: z
          .string()
          .min(1)
          .max(DECISION_SUMMARY_MAX_CHARS)
          .optional()
          .describe(
            "A plain sentence of what is being asked, for the node panel's " +
              "open-decisions list; without one it shows the question's own " +
              "first sentence, cut at the same bound.",
          ),
        options: z.array(z.string().min(1)).optional(),
        default: z
          .string()
          .min(1)
          .describe("The recommended answer; required for an open decision."),
        rationale: z.string().optional(),
        source: z.string().optional().describe("Where the full text is."),
        replaces: decisionIdField
          .optional()
          .describe(
            "The identifier of one closed decision this one replaces. " +
              "Defaults this decision's node and question from it.",
          ),
        parked: z
          .boolean()
          .optional()
          .describe(
            "Parks the decision: kept in the plan, stopping no step. Refused on a done node, naming the stage.",
          ),
        ...authorityFields,
        session: sessionField,
        idempotencyKey: idempotencyField,
      },
    },
    async (input) =>
      run(() =>
        withIdempotency(
          "decision_open",
          input.idempotencyKey,
          input,
          async (argsHash) => {
            let id = "";
            const result = await guardedWrite(
              input,
              `${input.nodeId ?? "project"}: decision opened`,
              (state) => {
                let old: Decision | undefined;
                if (input.replaces !== undefined) {
                  old = state.decisions.find((x) => x.id === input.replaces);
                  if (!old)
                    throw new NotFoundError(`no decision ${input.replaces}`);
                  if (old.chosen === null) {
                    throw new NotFoundError(
                      `refused: ${input.replaces} is open; only a closed decision can be replaced`,
                    );
                  }
                  if (old.replacedBy) {
                    throw new NotFoundError(
                      `refused: ${input.replaces} is already replaced by ${old.replacedBy}, which governs`,
                    );
                  }
                }
                const resolvedNode =
                  input.nodeId !== undefined
                    ? input.nodeId
                    : (old?.node ?? null);
                const resolvedNodeRecord =
                  resolvedNode === null
                    ? undefined
                    : state.nodes.find((x) => x.id === resolvedNode);
                if (resolvedNode !== null && !resolvedNodeRecord) {
                  throw new NotFoundError(`no node ${resolvedNode}`);
                }
                if (
                  input.parked &&
                  resolvedNodeRecord &&
                  resolvedNodeRecord.stage === "done"
                ) {
                  throw new NotFoundError(
                    `refused: ${resolvedNodeRecord.id} is done; a parked decision is never opened on a done node. Nothing was committed.`,
                  );
                }
                const question =
                  input.question !== undefined ? input.question : old?.question;
                if (question === undefined) {
                  throw new NotFoundError(
                    "refused: question is required unless `replaces` names a decision to inherit it from",
                  );
                }
                id = nextDecisionId(state);
                const decision: Decision = {
                  id,
                  node: resolvedNode,
                  question,
                  ...(input.summary ? { summary: input.summary } : {}),
                  opened: timestamp(now),
                  options: input.options ?? [],
                  default: input.default,
                  chosen: null,
                  decided: null,
                  rationale: input.rationale ?? null,
                  answeredBy: null,
                  ownerWords: null,
                  standing: false,
                  source: input.source ?? null,
                  replaces: input.replaces ?? null,
                  replacedBy: null,
                  ...(input.parked ? { parked: true } : {}),
                };
                state.decisions.push(decision);
                return {
                  task: null,
                  node: resolvedNode,
                  session: input.session ?? null,
                  note: `decision_open ${id}: ${question}${input.replaces ? `, replacing ${input.replaces}` : ""}`,
                };
              },
            );
            return afterWrite(
              result,
              { decisionId: id },
              input.session,
              idempotencyFor("decision_open", input.idempotencyKey, argsHash),
            );
          },
        ),
      ),
  );

  server.registerTool(
    "decision_close",
    {
      title: "Close a decision",
      description:
        "Records the owner's answer to an open decision and commits. " +
        WARNINGS_NOTE +
        " On a project decision (its own node null), every warning is " +
        "counted: there is no node to answer in full. A decision the " +
        "triager may close on its own (`triager.mayClose`, D334) may be " +
        "closed with neither `task` nor `ownerInstruction`, verified fresh " +
        "against the journal each time; an `ownerInstruction` alongside " +
        "such a close is refused (CLAUDE.md, Delegated tasks). A close may " +
        "instead carry `approvedBy`, the identifier of a closed, standing, " +
        "unreplaced decision in the citable set, with neither `task` nor " +
        "`ownerInstruction`: `chosen` must be character-identical to this " +
        "decision's own `default`, and the close may not itself carry " +
        "`standing: true`. The service checks only that: it does not read " +
        "prose to decide whether the cited decision is a new term, a " +
        "changed test condition, a new dependency, repository, grant, " +
        "credential or setting, spending, or an action only the owner can " +
        "take, nor whether a later decision or merge can undo this close — " +
        "the citing session attests to all of that itself (D423, D704). " +
        "Refused, naming the reversed decision and its replacement, while " +
        "the owner has reversed an earlier citing close and not yet " +
        "resumed it (D750).",
      inputSchema: {
        decisionId: decisionIdField,
        chosen: z.string().min(1),
        rationale: z.string().optional(),
        standing: z
          .boolean()
          .optional()
          .describe("True when the answer is a precedent."),
        approvedBy: decisionIdField
          .optional()
          .describe(
            "A closed, standing, unreplaced decision's identifier, citing " +
              "it as this close's own authority, beside neither `task` nor " +
              "`ownerInstruction`.",
          ),
        ...authorityFields,
        session: sessionField,
        idempotencyKey: idempotencyField,
      },
    },
    async (input) =>
      run(() =>
        withIdempotency(
          "decision_close",
          input.idempotencyKey,
          input,
          async (argsHash) => {
            // The one authority `decision_close` alone offers besides a
            // task or the owner's words (P5-N044, specification criterion
            // 13): a decision whose own kind is on `triager.mayClose`,
            // verified fresh here rather than trusted from whenever the
            // decision itself was opened — the one kind D334 keeps can
            // turn eligible later than the report that raised it.
            const read = await store().read();
            if (read.state === null) {
              return toolError(
                `orchestration/state.json at ${read.sha} does not validate`,
              );
            }
            const decision = read.state.decisions.find(
              (d) => d.id === input.decisionId,
            );
            let mayCloseVerified = false;
            if (decision && decision.chosen === null) {
              const triagerSettings = await readTriagerSettingsAt(read.sha);
              if (
                triagerSettings &&
                triagerSettings.enabled &&
                triagerSettings.mayClose.length > 0
              ) {
                const journalText = await store().readJournalAt(read.sha);
                const { fired, firedSession } = parseJournal(journalText);
                const taskOpens = parseTaskOpens(journalText);
                const authorizedAnswer = mayCloseAuthorizedAnswer(
                  decision.question,
                  triagerSettings.mayClose,
                  { fired, firedSession, taskOpens },
                );
                mayCloseVerified = authorizedAnswer === input.chosen;
              }
            }
            if (mayCloseVerified && input.ownerInstruction !== undefined) {
              return toolError(
                "refused: this decision is eligible to close under triager.mayClose; " +
                  "an ownerInstruction may not accompany that close (CLAUDE.md, " +
                  "Delegated tasks). Nothing was committed.",
              );
            }

            // approvedBy (P2-N300, specification §3): one authority per
            // close, checked here before anything else since the other
            // three authorities are each named in the refusal.
            if (input.approvedBy !== undefined) {
              const other =
                input.task !== undefined
                  ? `task ${input.task} is given`
                  : input.ownerInstruction?.trim()
                    ? "ownerInstruction is given"
                    : mayCloseVerified
                      ? "this decision is already authorized by triager.mayClose"
                      : null;
              if (other !== null) {
                return toolError(
                  `refused: approvedBy names ${input.approvedBy} and ${other}; one close carries one authority. Nothing was committed.`,
                );
              }
            }

            let node: string | null = null;
            let merged: string[] = [];
            let mergeCommits: Array<{ ref: string; sha: string }> = [];
            let leftOut: Array<{ ref: string; replacedBy: string }> = [];
            let mergedNodeForTools: Node | undefined;
            let mergedStateForTools: State | undefined;
            // Read once, reused by both parseMergeRuleSetting and (a
            // citing close alone) parseStandingCloses, so a close
            // carrying approvedBy makes no GitHub call a close without
            // one does not already make (specification §2, criterion 18).
            const settingsText = await store().readSettingsAt(read.sha);
            const mergeRuleSetting = parseMergeRuleSetting(settingsText);
            if (input.approvedBy !== undefined) {
              const standingCloses = parseStandingCloses(settingsText);
              checkApprovedByClose(
                read.state,
                {
                  decisionId: input.decisionId,
                  approvedBy: input.approvedBy,
                  chosen: input.chosen,
                  standing: input.standing,
                },
                standingCloses,
              );
            }
            const decisionNode =
              decision?.node !== null && decision?.node !== undefined
                ? read.state.nodes.find((n) => n.id === decision.node)
                : undefined;
            // Closing the last parked decision on a verifying node finishes
            // the deferred close (P6-N008, criterion 9; P6-N010, criterion
            // 4) — but only when no other cause still defers it, an
            // owner-approves merge rule among them (F4): the merge runs as
            // `write`'s step, against the condition `closeDecision` itself
            // checks, so nothing irreversible happens for a close the
            // invariants would refuse.
            const finishes =
              decision !== undefined &&
              decision.parked === true &&
              decision.node !== null &&
              read.state.decisions.filter(
                (d) =>
                  d.node === decision.node &&
                  d.chosen === null &&
                  d.parked === true &&
                  d.id !== decision.id,
              ).length === 0 &&
              decisionNode !== undefined &&
              effectiveMergeRule(decisionNode, mergeRuleSetting) !==
                "owner-approves" &&
              decisionNode.stage === "verifying";
            const step = finishes
              ? async (state: State): Promise<void> => {
                  const nodeId = decision!.node!;
                  await requirePendingDocs(
                    store(),
                    pullRequests,
                    state,
                    nodeId,
                  );
                  const ensured = await ensureMerged(
                    pullRequests,
                    mergeSetOf(state, nodeId),
                    undefined,
                    expectedHeads(state, nodeId),
                    supersededPullRequestsOf(state, nodeId),
                  );
                  merged = ensured.merged;
                  mergeCommits = ensured.mergeCommits;
                  leftOut = ensured.leftOut;
                  mergedNodeForTools = state.nodes.find((n) => n.id === nodeId);
                  mergedStateForTools = state;
                }
              : undefined;
            let result: WriteResult;
            try {
              result = await guardedWrite(
                {
                  ...input,
                  mayCloseVerified:
                    mayCloseVerified &&
                    input.task === undefined &&
                    input.ownerInstruction === undefined,
                },
                `${input.decisionId}: ${input.chosen}`,
                (state) => {
                  const applied = closeDecision(
                    state,
                    { ...input, answeredBy: input.session ?? null },
                    today(now),
                    mergeRuleSetting,
                  );
                  node = applied.decision.node;
                  return applied.event;
                },
                step,
              );
            } catch (err) {
              if (err instanceof WriteRefusedError && merged.length > 0) {
                throw new WriteRefusedError(err.findings, merged);
              }
              if (err instanceof NotMergeableError) {
                await appendMergeRefusalLine(
                  store(),
                  err,
                  {
                    node: decision?.node ?? null,
                    task: input.task ?? null,
                    session: input.session ?? null,
                  },
                  now(),
                );
              }
              throw err;
            }
            if (mergeCommits.length > 0) {
              await appendMergeWatchLines(
                store(),
                mergeCommits,
                node!,
                input.task ?? null,
                input.session ?? null,
                now(),
              );
              await checkPullRequestWatches(node!, "pull request merged");
              if (
                mergedNodeForTools !== undefined &&
                mergedStateForTools !== undefined
              ) {
                await dispatchAfterMergeToolsFor(
                  mergedStateForTools,
                  mergedNodeForTools,
                  mergeCommits,
                  input.task ?? null,
                );
              }
            }
            return afterWrite(
              result,
              {
                decisionId: input.decisionId,
                nodeId: node,
                ...(merged.length > 0 ? { merged, leftOut } : {}),
              },
              input.session,
              idempotencyFor("decision_close", input.idempotencyKey, argsHash),
            );
          },
        ),
      ),
  );

  server.registerTool(
    "run_read",
    {
      title: "Read a run",
      description:
        "`node` with an optional `number` answers that run: the node, the " +
        "number, the start, the end and its reason, the budget, the tasks, " +
        "nodes and pull requests under it, and its parked decisions. " +
        "`session` alone answers the runs woken to that session's mailbox " +
        "in the last six hours, as `watch_list` does. A run whose " +
        "`run-started` line lies outside the six months read is answered " +
        "unreadable, its start null.",
      inputSchema: {
        node: nodeId.optional(),
        number: z.number().int().positive().optional(),
        session: z
          .string()
          .min(1)
          .optional()
          .describe("Whose runs to answer: matched by session body."),
      },
    },
    async (input) =>
      run(async () => {
        if (input.node === undefined && input.session === undefined) {
          return toolError("refused: give `node` or `session`.");
        }
        const read = await store().read();
        if (read.state === null) {
          return toolError(
            `orchestration/state.json at ${read.sha} does not validate`,
          );
        }
        const state = read.state;

        if (input.node !== undefined) {
          const node = state.nodes.find((n) => n.id === input.node);
          if (!node) return toolError(`no node ${input.node}`);
          const journalText = await store().readJournalMonths(
            read.sha,
            RUN_JOURNAL_MONTHS,
          );
          const parsed = parseRunJournal(journalText);
          const starts = parsed.runStarted
            .filter((r) => r.node === node.id)
            .sort((a, b) => a.number - b.number);
          const ends = parsed.runEnded
            .filter((e) => e.node === node.id)
            .sort((a, b) => a.number - b.number);
          const number =
            input.number ??
            starts[starts.length - 1]?.number ??
            ends[ends.length - 1]?.number;
          if (number === undefined) {
            return toolError(`no run on ${node.id}`);
          }
          const started = starts.find((r) => r.number === number);
          const ended = ends.find((e) => e.number === number);
          const scope = nodeAndDescendants(state, node.id);
          const tasksUnder = state.tasks.filter(
            (t) =>
              scope.has(t.node) &&
              (started === undefined ||
                (t.opened !== null && t.opened >= started.ts)),
          );
          const pullRequests = [
            ...new Set(
              tasksUnder.filter((t) => t.pr !== null).map((t) => t.pr!),
            ),
          ];
          const budget = started?.budget ?? node.budget ?? null;
          const liveStatus =
            started !== undefined && node.budget !== undefined
              ? budgetStatus(state, node, started.ts, now())
              : undefined;
          let measuresField: Record<string, unknown> = {};
          if (started !== undefined) {
            const until = ended?.ts ?? now().toISOString();
            const fireParsed = parseJournal(journalText);
            const settings = await measureSettings();
            const { owner, repo } = requireProject();
            const measures = buildRunMeasures({
              state,
              node,
              number,
              scope,
              tasksUnder,
              pullRequests,
              journalText,
              parsed,
              mergeWatchOpens: fireParsed.mergeWatchOpens,
              firedSession: fireParsed.firedSession,
              fired: fireParsed.fired,
              started: started.ts,
              until,
              project: `${owner}/${repo}`,
              viewSessionLabel: VIEW_SESSION,
              settings,
            });
            measuresField = { measures: reduceRunMeasures(measures) };
          }
          return ok({
            node: node.id,
            number,
            start: started?.ts ?? null,
            budget,
            end: ended
              ? {
                  endedAt: ended.ts,
                  reason: ended.reason,
                  figures: ended.figures,
                  mailbox: ended.mailbox,
                }
              : null,
            ...(ended === undefined && liveStatus
              ? { figuresSoFar: liveStatus.figures }
              : {}),
            ...measuresField,
            nodes: [...scope],
            tasks: tasksUnder.map((t) => ({
              id: t.id,
              node: t.node,
              step: t.step,
              status: t.status,
              pr: t.pr,
            })),
            pullRequests,
            parkedDecisions: state.decisions
              .filter((d) => d.node === node.id && d.parked === true)
              .map((d) => ({
                id: d.id,
                question: d.question,
                chosen: d.chosen,
              })),
          });
        }

        const body = sessionBody(input.session!);
        if (body === null) return ok({ runs: [] });
        const journalText = await store().readJournalMonths(
          read.sha,
          RUN_JOURNAL_MONTHS,
        );
        const parsed = parseRunJournal(journalText);
        const { mailboxRegistered } = parseWatchJournal(journalText);
        const mailbox = registeredMailboxFor(mailboxRegistered, body);
        if (mailbox === null) return ok({ runs: [] });
        const windowStart = new Date(
          now().getTime() - 6 * 3600_000,
        ).toISOString();
        const runs = parsed.runEnded.filter(
          (e) => e.mailbox === mailbox && e.ts > windowStart,
        );
        return ok({
          runs: runs.map((e) => ({
            node: e.node,
            number: e.number,
            reason: e.reason,
            figures: e.figures,
            endedAt: e.ts,
          })),
        });
      }),
  );

  server.registerTool(
    "measures_read",
    {
      title: "Read the project's measures",
      description:
        "Answers the project's seven value measures (P5-N101, child 4; D605's " +
        "answer) over its fixed five windows — the last 7 days and each of the " +
        "4 weeks before — each naming the value it returns, its unit, its " +
        "direction and its source; a window with no line to read answers null " +
        "with its reason. Rests on no text match of a note: two journal " +
        "events carry it, `step-offered` and `close-refused`, decision wait " +
        "and lead time taking fields instead (`opened` on the decision, " +
        "`added` on the node). A measure that overlaps a `run_read` figure " +
        "cites it there; `run_read` is unchanged.",
      inputSchema: {
        until: z
          .string()
          .min(1)
          .optional()
          .describe(
            "The instant the five windows count back from, read by `Date`; " +
              "default: now.",
          ),
      },
    },
    async (input) =>
      run(async () => {
        let until = now();
        if (input.until !== undefined) {
          const parsed = new Date(input.until);
          if (Number.isNaN(parsed.getTime())) {
            return toolError(
              `refused: until ${JSON.stringify(input.until)} is not a date.`,
            );
          }
          until = parsed;
        }
        const read = await store().read();
        if (read.state === null) {
          return toolError(
            `orchestration/state.json at ${read.sha} does not validate`,
          );
        }
        const journalText = await store().readJournalMonths(
          read.sha,
          RUN_JOURNAL_MONTHS,
        );
        const { firedSession } = parseJournal(journalText);
        const settings = await improveSettings();
        const windows = buildProjectMeasuresOverWindows(
          {
            state: read.state,
            journalText,
            stepOffered: parseStepOfferedLines(journalText),
            closeRefused: parseCloseRefusedLines(journalText),
            mergeRefused: parseMergeRefusedLines(journalText),
            firedSession,
            taskOpens: parseTaskOpens(journalText),
            viewSessionLabel: VIEW_SESSION,
            minimumPerCell: settings.minimumPerCell,
          },
          until,
        );
        return ok({ windows });
      }),
  );

  server.registerTool(
    "flows_read",
    {
      title: "Read the project's flows",
      description:
        "Answers every flow the state holds (P5-N101, child 7, criterion " +
        "14): the share of closed runs inside its bounds, the median steps " +
        "and minutes against them, and any run still going. Counts only " +
        "the steps the service can see — its own calls and the view's " +
        "actions — named in every answer; a session's reading and the " +
        "owner's searching are never counted, only recorded by hand as an " +
        "improvement entry naming the flow (improvement_add's own flow), " +
        "and counted against adherence here. A flow id outside the " +
        "service's own known set answers with a reason, never a guess from " +
        "its steps' own text.",
      inputSchema: {},
    },
    async () =>
      run(async () => {
        const read = await store().read();
        if (read.state === null) {
          return toolError(
            `orchestration/state.json at ${read.sha} does not validate`,
          );
        }
        const journalText = await store().readJournalMonths(
          read.sha,
          RUN_JOURNAL_MONTHS,
        );
        const { firedSession } = parseJournal(journalText);
        const flows = buildAllFlowFigures(
          {
            state: read.state,
            journalText,
            stepOffered: parseStepOfferedLines(journalText),
            firedSession,
            taskOpens: parseTaskOpens(journalText),
          },
          timestamp(now),
        );
        return ok({ flows });
      }),
  );

  server.registerTool(
    "review_confirm_read",
    {
      title: "Read the improvements the review before accepted",
      description:
        "Answers, for a review node (P5-N101, child 8; plan criterion " +
        "15), the improvements accepted and done under the review " +
        "before it: every done child of that earlier round's own " +
        "review node, each with its outcome and note, where the " +
        "figure it named and its value then are recorded in prose. " +
        "The caller reads each against measures_read or flows_read " +
        "now and records whether it moved, whichever way it falls " +
        "(RU-019); one that moved a measure the right way while " +
        "reducing a flow's adherence, or the reverse, opens one " +
        "decision naming both figures, with amending the defined " +
        "ideal among its options. Answers none with no review before: " +
        "the first review confirms nothing. Read-only: needs no open " +
        "task.",
      inputSchema: {
        reviewNode: nodeId.describe("The review node this task is executing."),
      },
    },
    async (input) =>
      run(async () => {
        const read = await store().read();
        if (read.state === null) {
          return toolError(
            `orchestration/state.json at ${read.sha} does not validate`,
          );
        }
        const node = read.state.nodes.find((n) => n.id === input.reviewNode);
        if (node === undefined) {
          return toolError(`no node ${input.reviewNode}`);
        }
        if (node.title !== REVIEW_NODE_TITLE) {
          return toolError(
            `${input.reviewNode} is not a review node (title "${node.title}")`,
          );
        }
        const before = reviewBefore(read.state, input.reviewNode);
        const improvements = acceptedAndDoneSinceReviewBefore(
          read.state,
          input.reviewNode,
        ).map((n) => ({
          id: n.id,
          title: n.title,
          outcome: n.outcome,
          note: n.note,
          done: n.done,
        }));
        return ok({ reviewBefore: before?.id ?? null, improvements });
      }),
  );
}
