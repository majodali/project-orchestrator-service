/**
 * A reading (P2-N127): what the service answers about a preview at
 * one moment — `GET /health`, the identity `tools/call` answers, and
 * optionally one named call — built once per call and never carrying
 * the bearer token it was read with (criterion 11). Used by
 * `preview_read` and, with no named call, by a verify claim's own
 * `preview[]` entry (`previewForVerify`, src/stateTools.ts).
 *
 * Every outbound call is one HTTP request — `GET /health`, or a
 * single `tools/call` POST with no `initialize` handshake, the wire
 * shape `scripts/preview-endpoint-check.sh` already settled (F3) —
 * each bounded by `PREVIEW_HTTP_TIMEOUT_MS` (criterion 7). The token
 * is read fresh each call through `getFireToken`
 * (`src/fire/secrets.ts`), which already caches by secret name; no
 * new dependency, global `fetch` (R14).
 */

import { answerBytes } from "./model/answerBudgets.js";

export const PREVIEW_HTTP_TIMEOUT_MS = 5_000;
export const PREVIEW_REREAD_WAIT_SECONDS = 60;
const REASON_MAX = 300;

export interface PreviewReadTarget {
  readonly endpoint: string;
  readonly projectPath: string;
  readonly tokenSecret: string;
}

export interface NamedCall {
  readonly name: string;
  readonly arguments?: Record<string, unknown>;
}

export interface ReadingHealth {
  readonly http: number;
  readonly status: string | null;
}

export interface ReadingIdentity {
  readonly commit: string;
  readonly project?: string;
  readonly invokedQualifier?: string;
}

export interface ReadingCall {
  readonly name: string;
  readonly result: unknown;
  readonly isError: boolean;
}

export interface Reading {
  readonly endpoint: string;
  readonly project: string;
  readonly pullRequest: string;
  readonly health?: ReadingHealth;
  readonly identity: ReadingIdentity | null;
  readonly expectedCommit: string | null;
  readonly serves: boolean | null;
  readonly waitSeconds?: number;
  readonly reason?: string;
  readonly call?: ReadingCall;
  readonly takenAt: string;
}

export interface PreviewReadRuntime {
  readonly getToken: (secretName: string) => Promise<string>;
  readonly fetchImpl?: typeof fetch;
  readonly now: () => Date;
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function describeErr(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function stripTrailingSlash(endpoint: string): string {
  return endpoint.replace(/\/+$/, "");
}

function isoNoMillis(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

interface RpcAnswer {
  readonly isError: boolean;
  readonly structuredContent: unknown;
  readonly text?: string;
}

async function rpcCall(
  fetchImpl: typeof fetch,
  endpoint: string,
  projectPath: string,
  token: string,
  name: string,
  args: Record<string, unknown> | undefined,
): Promise<RpcAnswer> {
  const res = await fetchImpl(`${endpoint}/mcp/${projectPath}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args ?? {} },
    }),
    signal: AbortSignal.timeout(PREVIEW_HTTP_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} calling ${name}`);
  }
  const body = (await res.json()) as {
    result?: {
      isError?: boolean;
      structuredContent?: unknown;
      content?: Array<{ type: string; text?: string }>;
    };
    error?: { message?: string };
  };
  if (body.error) {
    throw new Error(
      body.error.message ?? "the preview answered a JSON-RPC error",
    );
  }
  const result = body.result ?? {};
  return {
    isError: result.isError === true,
    structuredContent: result.structuredContent,
    text: Array.isArray(result.content)
      ? result.content.map((c) => c.text ?? "").join("")
      : undefined,
  };
}

/** Reads the preview `target` names, against `expectedCommit` (the
 * pull request's `merge_commit_sha`, or null when it is not known),
 * optionally making `call` after the identity call. Never throws: a
 * leg that fails is a `reason`, naming the leg and what it answered
 * (never the token). */
export async function readPreview(
  target: PreviewReadTarget,
  expectedCommit: string | null,
  pullRequest: string,
  runtime: PreviewReadRuntime,
  call?: NamedCall,
): Promise<Reading> {
  const fetchImpl = runtime.fetchImpl ?? fetch;
  const endpoint = stripTrailingSlash(target.endpoint);
  const takenAt = isoNoMillis(runtime.now());

  let health: ReadingHealth | undefined;
  let reason: string | undefined;
  try {
    const res = await fetchImpl(`${endpoint}/health`, {
      signal: AbortSignal.timeout(PREVIEW_HTTP_TIMEOUT_MS),
    });
    let status: string | null = null;
    try {
      const body = (await res.json()) as { status?: unknown };
      if (typeof body.status === "string") status = body.status;
    } catch {
      // Not JSON, or no body: health is still the HTTP status.
    }
    health = { http: res.status, status };
  } catch (err) {
    reason = cut(`health: ${describeErr(err)}`, REASON_MAX);
  }

  let identity: ReadingIdentity | null = null;
  let readingCall: ReadingCall | undefined;
  try {
    const token = await runtime.getToken(target.tokenSecret);
    const identityAnswer = await rpcCall(
      fetchImpl,
      endpoint,
      target.projectPath,
      token,
      "service_identity",
      undefined,
    );
    if (identityAnswer.isError) {
      reason ??= cut(
        `identity: ${identityAnswer.text ?? "the preview answered an error"}`,
        REASON_MAX,
      );
    } else if (
      identityAnswer.structuredContent &&
      typeof identityAnswer.structuredContent === "object" &&
      "commit" in identityAnswer.structuredContent
    ) {
      identity = identityAnswer.structuredContent as ReadingIdentity;
    }
    if (call) {
      const callAnswer = await rpcCall(
        fetchImpl,
        endpoint,
        target.projectPath,
        token,
        call.name,
        call.arguments,
      );
      readingCall = {
        name: call.name,
        result: callAnswer.structuredContent ?? callAnswer.text ?? null,
        isError: callAnswer.isError,
      };
    }
  } catch (err) {
    reason ??= cut(`identity: ${describeErr(err)}`, REASON_MAX);
  }

  const serves =
    identity?.commit != null && expectedCommit != null
      ? identity.commit === expectedCommit
      : null;

  return {
    endpoint,
    project: target.projectPath,
    pullRequest,
    ...(health ? { health } : {}),
    identity,
    expectedCommit,
    serves,
    ...(serves !== true ? { waitSeconds: PREVIEW_REREAD_WAIT_SECONDS } : {}),
    ...(reason ? { reason } : {}),
    ...(readingCall ? { call: readingCall } : {}),
    takenAt,
  };
}

/** Bounds a reading to `budgetBytes` (criterion 6: `shortened` names
 * the cut), cutting the named call's own result first — the only
 * field with no bound of its own — and the reason further only if
 * that still is not enough. */
export function boundReading(
  reading: Reading,
  budgetBytes: number,
): Reading & { shortened?: string } {
  if (answerBytes(reading) <= budgetBytes) return reading;
  let next: Reading & { shortened?: string } = reading;
  if (next.call) {
    const over = answerBytes(next) - budgetBytes;
    const resultText =
      typeof next.call.result === "string"
        ? next.call.result
        : JSON.stringify(next.call.result);
    const keep = Math.max(0, resultText.length - over - 20);
    next = {
      ...next,
      call: { ...next.call, result: cut(resultText, keep) },
      shortened: "the named call's result: cut to fit the budget",
    };
  }
  if (answerBytes(next) > budgetBytes && next.reason) {
    next = {
      ...next,
      reason: cut(next.reason, 100),
      shortened: next.shortened
        ? `${next.shortened}; the reason: cut further`
        : "the reason: cut further",
    };
  }
  return next;
}
