/**
 * The per-request scope the log helper reads (node P2-N262,
 * specification §3): the request identifier and the project a `/mcp`
 * or `/view` call named, and the place (a tool's name or a route's
 * path pattern) it is answering from — set once by the app
 * (src/httpApp.ts) for the whole request, read by `src/model/writeLog.ts`
 * so neither a write-step line nor a service-error line needs its own
 * caller to pass them through every call. A module-level value would
 * be enough under Lambda (one request per container, the plan's own
 * reading), but `AsyncLocalStorage` is permitted there too and costs
 * nothing here — it keeps concurrent requests (local dev, and the
 * test suite's own parallel calls) from ever crossing streams.
 */

import { AsyncLocalStorage } from "node:async_hooks";

export interface RequestScope {
  requestId: string | null;
  project: string | null;
  place: string | null;
}

const EMPTY_SCOPE: RequestScope = {
  requestId: null,
  project: null,
  place: null,
};

const storage = new AsyncLocalStorage<RequestScope>();

/** Runs `fn` with `scope` as the ambient request scope for its whole
 * async extent: every call inside it, however deep, reads this same
 * scope — or a later mutation of it, the object given is shared,
 * never cloned — through `getRequestScope`. */
export function runWithRequestScope<T>(
  scope: RequestScope,
  fn: () => Promise<T>,
): Promise<T> {
  return storage.run(scope, fn);
}

/** The ambient scope, or all-null fields outside any
 * `runWithRequestScope` — every test, the CLI, and anything else that
 * never wraps itself in one, exactly the shape every existing caller
 * already satisfies. */
export function getRequestScope(): RequestScope {
  return storage.getStore() ?? EMPTY_SCOPE;
}
