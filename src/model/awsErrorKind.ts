/**
 * How an AWS SDK call's own rejection is told apart, shared by every
 * read this service makes of its own account (node P2-N262): a
 * permission the execution role lacks, from anything else the call
 * might fail with, and an abort this service's own budget caused
 * (`./checkBudget.ts`) from a real AWS-side failure. First used by
 * `./killedRequests.ts` (node P2-N267); `./stackInfo.ts` (node
 * P2-N268) shares it rather than repeating the same two checks.
 */

export function isAccessDenied(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "AccessDeniedException" || err.name === "AccessDenied")
  );
}

export function isAbort(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}
