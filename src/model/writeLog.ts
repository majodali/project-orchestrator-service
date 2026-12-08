/**
 * One log line per step of a write (node P2-N258, criterion 7): the
 * function logs nothing of its own between START and END (the node's
 * note), so the only record of a request that is killed mid-flight is
 * CloudWatch's own REPORT line — Duration and Status, nothing about
 * what the function was doing. This gives the next such fault a line
 * to read instead: one `write-step` entry per step (`read`, `commit`,
 * and each best-effort step after the commit — the marker, the held
 * state, each post-commit check), naming the step and how many
 * milliseconds it took. Never a secret, never file content: only the
 * step's name, its duration, and identifiers already public in the
 * state file (sha, node, task).
 */
export interface WriteStepFields {
  sha?: string | null;
  node?: string | null;
  task?: string | null;
  /** Set only when the step was abandoned for running out of its own
   * time budget (`checkBudget.ts`) rather than finishing, whichever
   * way it finished. */
  deferred?: boolean;
}

export function logWriteStep(
  step: string,
  ms: number,
  fields: WriteStepFields = {},
): void {
  console.log(
    JSON.stringify({
      event: "write-step",
      step,
      ms: Math.round(ms),
      ...fields,
    }),
  );
}

/** Times `fn`, logging `step` with its elapsed milliseconds once it
 * settles — on a rejection too, so one step's own failure is still
 * timed and still logged before it propagates. */
export async function timedStep<T>(
  step: string,
  fields: WriteStepFields,
  fn: () => Promise<T>,
): Promise<T> {
  const startedAt = Date.now();
  try {
    return await fn();
  } finally {
    logWriteStep(step, Date.now() - startedAt, fields);
  }
}
