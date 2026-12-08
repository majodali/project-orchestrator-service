/**
 * Starts the merged node's `afterMerge` tools at one of the four
 * merges the service makes (P6-N007, child A4; docs/specs/
 * p6-n007-tool-points-in-the-service.md, Criteria of child A4,
 * criterion 1): called beside `appendMergeWatchLines`
 * (`src/fire/run.ts`), after the write that merged has committed, on
 * the node repository's default branch with the merge commit as the
 * subject (criterion 2) — through `ensureToolRun`, the one module
 * every tool point calls, so this adds no dispatch or lookup code of
 * its own.
 *
 * No tool refuses or undoes a merge, and none refuses the write that
 * made it (criterion 3): every failure here is caught, logged, and
 * recorded as a `tool-run-closed` line of verdict `none` for the key
 * that could not be started, so a later check finds it already closed
 * and never retries the dispatch — the same key a successful dispatch
 * would have used, since the identifier is a pure function of the
 * node, the point, the workflow and the subject commit.
 */

import { parsePullRequestRef } from "../planRegister/pullRequests.js";
import type {
  ToolDispatch,
  ToolRunReader,
} from "../planRegister/toolRunClient.js";
import type {
  ToolAttributesAcceptanceCheck,
  ToolAttributesFence,
} from "./attributes.js";
import {
  findToolRun,
  parseToolRunJournal,
  toolRunClosedLine,
  toolRunIdentifier,
} from "./ledger.js";
import { ensureToolRun } from "./run.js";

export interface AfterMergeDispatchDeps {
  readonly getToolRun: (
    owner: string,
    repo: string,
  ) => ToolDispatch & ToolRunReader;
  readonly defaultBranch: (repository: string) => Promise<string>;
  readonly readJournal: () => Promise<string>;
  readonly appendJournalLine: (
    message: string,
    buildLine: () => string,
  ) => Promise<unknown>;
  readonly now: () => Date;
}

export interface AfterMergeDispatchNode {
  readonly id: string;
  readonly title: string;
  readonly stage: string;
}

/** What is the same for every merge commit of one merged node: the
 * project the tool was dispatched for, and the node's own fence and
 * acceptance check, resolved once by the caller. */
export interface AfterMergeDispatchAttributes {
  readonly project: string;
  readonly fence: ToolAttributesFence | null;
  readonly acceptanceCheck: ToolAttributesAcceptanceCheck | null;
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isoSeconds(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** What `ensureToolRun` throwing for `identifier` leaves behind: logs
 * the failure either way, then, only when no `tool-run` line was
 * actually opened for it (the dispatch call itself never succeeded),
 * records it closed `none` with no run ever started (criterion 3) —
 * reusing the merge watch's own ledger shape so a later check finds
 * it closed and tries nothing again. When an open line exists, the
 * dispatch did succeed and only the immediate read that follows it
 * failed (a transient error, say): nothing is closed, and the
 * after-merge tool check's own lazy read tries again later, exactly
 * as it would for any other open run. */
async function recordUnstarted(
  deps: AfterMergeDispatchDeps,
  identifier: string,
  node: string,
  workflow: string,
  detail: string,
): Promise<void> {
  console.error(
    `after-merge tool ${workflow} could not be started for ${node}: ${detail}`,
  );
  const journal = parseToolRunJournal(await deps.readJournal());
  const { open } = findToolRun(journal, identifier);
  if (open !== null) return;
  await deps.appendJournalLine(`${node}: tool run closed`, () =>
    toolRunClosedLine({
      ts: isoSeconds(deps.now()),
      identifier,
      verdict: "none",
    }),
  );
}

/**
 * Dispatches `workflows` (the merged node's effective `afterMerge`
 * list) for each of `mergeCommits`, one `tool-run` line per merge
 * commit and tool (criterion 2). `workflows` empty makes no GitHub
 * call at all (criterion 8).
 */
export async function dispatchAfterMergeTools(
  deps: AfterMergeDispatchDeps,
  mergeCommits: readonly { ref: string; sha: string }[],
  node: AfterMergeDispatchNode,
  workflows: readonly string[],
  task: string | null,
  attributes: AfterMergeDispatchAttributes,
): Promise<void> {
  if (workflows.length === 0) return;
  for (const mc of mergeCommits) {
    const parsed = parsePullRequestRef(mc.ref);
    const repository = parsed ? `${parsed.owner}/${parsed.repo}` : mc.ref;
    const [owner, repo] = repository.split("/") as [string, string];
    let dispatchedRef: string;
    try {
      dispatchedRef = await deps.defaultBranch(repository);
    } catch (err) {
      for (const workflow of workflows) {
        await recordUnstarted(
          deps,
          toolRunIdentifier(node.id, "afterMerge", workflow, mc.sha),
          node.id,
          workflow,
          `could not read ${repository}'s default branch: ${describeError(err)}`,
        );
      }
      continue;
    }
    const client = deps.getToolRun(owner, repo);
    for (const workflow of workflows) {
      try {
        await ensureToolRun(
          {
            dispatch: client,
            read: client,
            readJournal: deps.readJournal,
            appendJournalLine: deps.appendJournalLine,
            now: deps.now,
          },
          {
            owner,
            repo,
            workflowFile: workflow,
            node: node.id,
            task,
            point: "afterMerge",
            subjectCommit: mc.sha,
            dispatchedRef,
            attributes: {
              project: attributes.project,
              node: node.id,
              title: node.title,
              stage: node.stage,
              repository,
              task,
              step: null,
              pullRequest: mc.ref,
              pullRequestNumber: parsed?.number ?? null,
              fence: attributes.fence,
              acceptanceCheck: attributes.acceptanceCheck,
            },
          },
        );
      } catch (err) {
        await recordUnstarted(
          deps,
          toolRunIdentifier(node.id, "afterMerge", workflow, mc.sha),
          node.id,
          workflow,
          describeError(err),
        );
      }
    }
  }
}
