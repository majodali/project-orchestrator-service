/**
 * The Lambda context's own `getRemainingTimeInMillis`, read from the
 * Hono context's env bindings (`hono/aws-lambda`'s `handle()` sets
 * this; neither the local dev server nor a bare `app.request()` call
 * ever does, so both are `undefined`, the same as every other
 * Lambda-only signal). Shared between the MCP endpoint
 * (src/httpApp.ts, P2-N171 criterion 1) and the web view's write
 * routes (src/view/routes.ts, P2-N176 criterion 3), so both forward
 * the same signal into the state store's own retry budget
 * (src/model/store.ts).
 */

import type { Context } from "hono";
import type { LambdaContext } from "hono/aws-lambda";

export interface LambdaEnvBindings {
  lambdaContext?: LambdaContext;
}

export function remainingTimeMs(c: Context): (() => number) | undefined {
  const ctx = (c.env as LambdaEnvBindings | undefined)?.lambdaContext;
  return ctx ? () => ctx.getRemainingTimeInMillis() : undefined;
}
