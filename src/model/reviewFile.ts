/**
 * The review round as a file (P6-N052, docs/specs/
 * p6-n009-review-rules-in-the-service.md, Criteria of child A3): a
 * verify close's `report` is written, in the close's own commit, to
 * `orchestration/reviews/<verified node>/<round>-<task>.md`. `<round>`
 * is the count of verify tasks on the check node including this one,
 * so a reworked node's second round is `2` (criterion 4) — the same
 * check node is reused across rounds (the rework resets its stage
 * rather than adding a new one), so counting its own verify tasks in
 * the order they were opened is enough; no field records the round
 * number itself.
 */

import { type Node, type State, type Task } from "./schema.js";

export const REVIEWS_DIR = "orchestration/reviews";

/** The review file path's own pattern, read by
 * `isWritablePath` (./store.ts) and by the view to link a round. */
export const REVIEW_FILE_PATTERN =
  /^orchestration\/reviews\/P\d+-N\d+\/\d+-T\d{3,}\.md$/;

export interface ReviewRound {
  round: number;
  task: Task;
  checkNodeId: string;
}

/** Every review round recorded against `node`, oldest first: one
 * entry per verify task on each of its check-node children, numbered
 * by that task's position among its own check node's verify tasks
 * (criterion 4). A node with no check node, or whose check node has
 * no verify task yet, answers none. Given a check node directly
 * (criterion 8, a check node's own page), its own verify tasks are
 * the rounds. */
export function reviewRoundsOf(
  state: State,
  node: Node,
  children: Map<string, Node[]>,
): ReviewRound[] {
  const checks =
    node.kind === "check"
      ? [node]
      : (children.get(node.id) ?? []).filter((c) => c.kind === "check");
  const out: ReviewRound[] = [];
  for (const check of checks) {
    const verifyTasks = state.tasks.filter(
      (t) => t.node === check.id && t.step === "verify",
    );
    verifyTasks.forEach((task, i) => {
      out.push({ round: i + 1, task, checkNodeId: check.id });
    });
  }
  return out;
}

/** The path a review round's file is written to (criterion 3). */
export function reviewFilePath(
  verifiedNodeId: string,
  round: number,
  taskId: string,
): string {
  return `${REVIEWS_DIR}/${verifiedNodeId}/${round}-${taskId}.md`;
}

/** The file's content: the opening block, field by field, then the
 * report verbatim (criterion 5). */
export function renderReviewFile(input: {
  verifiedNodeId: string;
  checkNodeId: string;
  taskId: string;
  status: string;
  session: string | null;
  model: string | null;
  date: string;
  pullRequests: readonly string[];
  report: string;
}): string {
  const lines = [
    `Verified node: ${input.verifiedNodeId}`,
    `Check node: ${input.checkNodeId}`,
    `Task: ${input.taskId}`,
    `Status: ${input.status}`,
    `Session: ${input.session ?? "none"}`,
    `Model: ${input.model ?? "none"}`,
    `Date: ${input.date}`,
    `Pull requests: ${
      input.pullRequests.length > 0 ? input.pullRequests.join(", ") : "none"
    }`,
    "",
    input.report,
  ];
  return lines.join("\n");
}
