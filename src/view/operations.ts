/**
 * The operations the view may start on a node (P2-N223, C2; the
 * specification of p2-n223-aws-operations.md, criterion 10): a fixed
 * allowlist in the service's own source, never a free command, each
 * naming the node it runs on. `rerun-failed-run` is the allowlist's
 * only member in this slice — GitHub's `rerun-failed-jobs` through the
 * installed App (../planRegister/rerunFailedRun.ts), with the
 * permission `GithubAppPreviewDispatch` already holds. The function
 * itself holds no AWS power and makes no model call: an operation is
 * a GitHub API call and one journal line (criterion 12).
 */

export const OPERATIONS = ["rerun-failed-run"] as const;

export type Operation = (typeof OPERATIONS)[number];

export function isOperation(value: string): value is Operation {
  return (OPERATIONS as readonly string[]).includes(value);
}

/** The `operation-started` journal event (criterion 12): naming the
 * operation, the project, the node, the run, who started it and
 * GitHub's own answering status. Never a write of
 * `orchestration/state.json`. */
export interface OperationStartedLine {
  readonly ts: string;
  readonly event: "operation-started";
  readonly operation: Operation;
  readonly project: string;
  readonly node: string;
  readonly run: string;
  readonly session: string;
  readonly status: number;
}

export function operationStartedLine(
  line: Omit<OperationStartedLine, "event">,
): string {
  return JSON.stringify({ event: "operation-started", ...line });
}
