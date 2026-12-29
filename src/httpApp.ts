/**
 * The HTTP surface. One Hono app, shared byte-for-byte between the
 * local dev server (src/localServer.ts) and the Lambda handler
 * (src/lambda.ts), so what is verified locally is what is deployed.
 *
 * Routes:
 *   GET  /health  — unauthenticated liveness check (no MCP framing).
 *   ALL  /mcp/:owner/:repo
 *                   — the MCP endpoint, bearer-token authenticated.
 *                   `/mcp/<owner>/<repo>` names the project the call
 *                   is for, resolved against the deployment's project
 *                   list (MCP_PROJECTS / MCP_PROJECT, src/projects.ts)
 *                   before any tool runs; a path outside the list is
 *                   refused and nothing is read (P2-N054, design 1).
 *                   The bare `/mcp`, with no project segment, is
 *                   retired (P2-N059): bearer-token authenticated,
 *                   then refused naming the current address
 *                   (`/mcp/<owner>/<repo>`), that the called address
 *                   is retired, and to stop and tell the person
 *                   (P2-N230).
 *                   Stateless streamable HTTP: a fresh McpServer and
 *                   transport per request (no session store), and
 *                   `enableJsonResponse: true` so every response is a
 *                   single JSON body rather than an SSE stream — the
 *                   shape a buffered Lambda-proxy response can carry.
 *                   The tools read and write orchestration/state.json
 *                   of the resolved project's repository through the
 *                   GitHub App (src/stateTools.ts). A fault that
 *                   escapes the SDK's own `tools/call` dispatch —
 *                   never a tool's own error, always caught and
 *                   answered as a worded refusal — answers a JSON-RPC
 *                   error body at 200, never Hono's bare "Internal
 *                   Server Error" at 500 (`mcpFaultResponse`, P2-N252).
 *   GET  /view/sign-in, POST /view/sign-in, GET /view, GET /view/node/*,
 *   GET  /view/task/*
 *                 — the web view: server-rendered pages of the state
 *                   file at one commit, behind the view cookie, never
 *                   the MCP bearer token. See src/view/routes.ts.
 *   GET  /view/app.js, GET /view/version
 *                 — the view's one first-party script, and the route
 *                   it polls for a newer commit (src/view/appScript.ts).
 *   POST /github/webhook
 *                 — the GitHub App's `push` webhook (node P2-N025, C5),
 *                   authenticated by `X-Hub-Signature-256`, never the
 *                   bearer token. See src/webhook/route.ts.
 */

import { Hono } from "hono";
import type { Context } from "hono";
import { cors } from "hono/cors";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

import { requireBearerToken } from "./auth.js";
import { parseInvokedQualifier } from "./lambdaQualifier.js";
import { createMcpServer } from "./mcpServer.js";
import type { CreateMcpServerOptions } from "./mcpServer.js";
import { findProject, projectId } from "./projects.js";
import type { Project } from "./projects.js";
import { PROJECTS_PATH, resolveProjectList } from "./projectList.js";
import type { ResolveProjectListOptions } from "./projectList.js";
import { defaultStoreForProject } from "./stateTools.js";
import { addImprovementEntry } from "./model/loop.js";
import { NODE_ID } from "./model/schema.js";
import {
  appendServiceErrorJournalLine,
  logServiceError,
} from "./model/writeLog.js";
import {
  getRequestProjectList,
  getRequestScope,
  logGithubCalls,
  runWithRequestScope,
  setRequestProjectList,
} from "./model/requestScope.js";
import { getServiceIdentity } from "./serviceInfo.js";
import type { InvokedQualifierInfo } from "./serviceInfo.js";
import { describeLastSeenGithubRateLimit } from "./planRegister/defaultFetcher.js";
import { getDefaultHeldStateWriter } from "./heldState/default.js";
import {
  defaultLogGroupName,
  getDefaultLogEventsClient,
} from "./model/killedRequestsDefault.js";
import {
  defaultFunctionName,
  defaultStackName,
  getDefaultStackInfoClient,
} from "./model/stackInfoDefault.js";
import { isViewPath, registerViewRoutes } from "./view/routes.js";
import type { ViewOptions } from "./view/routes.js";
import { registerWebhookRoutes } from "./webhook/route.js";
import type { WebhookOptions } from "./webhook/route.js";
import { remainingTimeMs } from "./lambdaRemainingTime.js";
import type { LambdaEnvBindings } from "./lambdaRemainingTime.js";

/** `/mcp/:owner/:repo` or `/view/:owner/:repo/...`'s own project
 * segment, read straight off the path (node P2-N266, specification
 * §3): cheaper than waiting for each route's own `resolveProject`,
 * and every service error this request hits, caught anywhere in the
 * call tree, wants the project named whether or not that call ever
 * runs. `/github/webhook` names no project this way — it learns one,
 * if at all, only once its own payload parses — so a service error
 * there carries `project: null` unless its own catch names one. */
const REQUEST_PROJECT = /^\/(?:mcp|view)\/([^/]+)\/([^/]+)(?:\/|$)/;

function projectFromPath(path: string): string | null {
  const match = REQUEST_PROJECT.exec(path);
  return match ? `${match[1]}/${match[2]}` : null;
}

export interface CreateAppOptions {
  /** Test-only: the state tools' store and clock (src/stateTools.ts). */
  state?: CreateMcpServerOptions["state"];
  /** Test-only: the wake tools' mailbox comment client (src/wake/tool.ts). */
  wake?: CreateMcpServerOptions["wake"];
  /** Test-only: the watch tools' store and runtime (src/watch/tools.ts). */
  watch?: CreateMcpServerOptions["watch"];
  /** Test-only: the triager's own tool's store and runtime
   * (src/triager/tools.ts). */
  triager?: CreateMcpServerOptions["triager"];
  /** Test-only: `service_ops_read`'s own log and stack clients
   * (src/opsReadTools.ts, node P2-N268). */
  opsRead?: CreateMcpServerOptions["opsRead"];
  /** Test-only: the web view's reader and clock (src/view/routes.ts). */
  view?: ViewOptions;
  /** Test-only: the webhook route's project list, marker and secret
   * (src/webhook/route.ts). */
  webhook?: WebhookOptions;
  /** Test-only: the served project list's own resolver options
   * (src/projectList.ts, node P6-N087) — the reader, clock and memo a
   * test gives its own anchor, so a test can exercise the file
   * winning, a malformed file's refusal, or a fallback without
   * reaching real git or sharing another test's memo. Production
   * takes every default. */
  projectList?: ResolveProjectListOptions;
}

/** True for a path the request-scope middleware resolves the served
 * project list for before `next()` runs (node P6-N087, specification
 * §3): every `/mcp/` call, every view path, and the webhook — the
 * only three places any of the five readers run. `/health` and `/`
 * answer `false`, so neither makes a GitHub call. Exported so a test
 * can check the boundary directly, without a full request. */
export function needsProjectList(path: string): boolean {
  return (
    path.startsWith("/mcp/") || isViewPath(path) || path === "/github/webhook"
  );
}

/**
 * What `/mcp/:owner/:repo` answers when something escapes the MCP
 * SDK's own `tools/call` dispatch, which already catches a tool's own
 * errors (`src/stateTools.ts`'s `run`, and the SDK's own handler
 * around it) and answers them as a worded `CallToolResult` — never
 * thrown this far (P2-N252, criterion 2). Anything that still reaches
 * here is a transport- or protocol-level fault, not a tool's business
 * logic: a Lambda timeout mid-request (`template.yaml`'s 29-second
 * `Timeout`, tight for a `verify` claim's own sequential GitHub reads),
 * or a fault inside the SDK or the transport itself. Unhandled, Hono's
 * own default `errorHandler` (`node_modules/hono/dist/hono-base.js`)
 * answers the bare text "Internal Server Error" at 500 — the exact
 * fault a fired session hit calling `task_open` for P2-N250 (D581):
 * answered HTTP 500 twice with no word a caller could read or act on.
 * This answers instead a JSON-RPC error body a caller can read, at
 * 200, so no caller ever sees a bare 500 from this route. Exported so
 * a test can call it directly, without reproducing the exact fault
 * that reaches it. */
export function mcpFaultResponse(c: Context, err: unknown): Response {
  const message = err instanceof Error ? err.message : String(err);
  logServiceError("mcp-dispatch", err);
  return c.json(
    {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32603, message: `internal error: ${message}` },
    },
    200,
  );
}

/** What a `tools/call` request named, for naming the service's own
 * symptom of an error that escaped it (P5-N113, criterion 6). */
export interface ToolCallInfo {
  tool?: string;
  nodeId?: string;
  taskId?: string;
  step?: string;
}

/** Peeks at a `tools/call` request's tool name and a few common
 * identifying arguments, from a clone of its body so
 * `transport.handleRequest` still reads the original in full: never
 * more than a best guess, for naming a symptom, never for anything
 * the MCP protocol itself answers. `{}` for anything else, or a body
 * that fails to parse as JSON. */
export async function peekToolCall(req: Request): Promise<ToolCallInfo> {
  try {
    const body = (await req.clone().json()) as {
      method?: unknown;
      params?: { name?: unknown; arguments?: Record<string, unknown> };
    };
    if (body?.method !== "tools/call") return {};
    const args = body.params?.arguments ?? {};
    return {
      tool:
        typeof body.params?.name === "string" ? body.params.name : undefined,
      nodeId: typeof args.nodeId === "string" ? args.nodeId : undefined,
      taskId: typeof args.taskId === "string" ? args.taskId : undefined,
      step: typeof args.step === "string" ? args.step : undefined,
    };
  } catch {
    return {};
  }
}

/** Builds the service's own symptom entry (P5-N113, criterion 6) for
 * an error that escaped every registered tool's own handling and
 * reached the transport: pure, so the place and text it picks are
 * tested without a store, a transport or a project. `place` prefers
 * the node, then the task, `peekToolCall` read, falling back to the
 * tool's own name, or "mcp" with none. */
export function buildUnhandledErrorEntry(
  info: ToolCallInfo,
  err: unknown,
  now: () => Date = () => new Date(),
): {
  place: { node: string } | { task: string } | { tool: string };
  text: string;
  at: string;
} {
  const at = now().toISOString();
  const where = info.tool
    ? `${info.tool}${
        info.nodeId
          ? ` on ${info.nodeId}`
          : info.taskId
            ? ` on ${info.taskId}`
            : ""
      }${info.step ? ` (${info.step})` : ""}`
    : "an MCP call";
  const message = err instanceof Error ? err.message : String(err);
  const text =
    `Unhandled error: ${where} at ${at} answered the caller a generic failure instead of a refusal: ${message}`.slice(
      0,
      240,
    );
  const place =
    info.nodeId && NODE_ID.test(info.nodeId)
      ? { node: info.nodeId }
      : info.taskId && /^T\d{3,}$/.test(info.taskId)
        ? { task: info.taskId }
        : { tool: info.tool ?? "mcp" };
  return { place, text, at };
}

/** The invoked Lambda qualifier, for `service_identity`; undefined
 * when there is no Lambda context at all. */
function invokedQualifier(c: Context): InvokedQualifierInfo | undefined {
  const invokedFunctionArn = (c.env as LambdaEnvBindings | undefined)
    ?.lambdaContext?.invokedFunctionArn;
  if (!invokedFunctionArn) return undefined;
  return { qualifier: parseInvokedQualifier(invokedFunctionArn) ?? "$LATEST" };
}

/** Resolves the project a `/mcp/:owner/:repo` call is for, from the
 * resolution the top-level middleware already put on the request
 * scope (node P6-N087, specification §3) — never `loadProjectList`
 * itself any more. Returns the response to send instead when no
 * resolution reached the scope at all (a loud programming error, never
 * a quiet fallback), the deployment's project list is misconfigured
 * (RU-013), or the named path is outside it; none of the three names
 * a token or another project (criterion 3). Exported so a test can
 * call it directly, outside any request scope, and see the first case
 * (node P6-N087, specification §3). */
export function resolveProject(
  c: Context,
  params: { owner: string; repo: string },
): Project | Response {
  const resolved = getRequestProjectList();
  if (!resolved) {
    return c.json(
      {
        error: "server_misconfigured",
        reason: `the deployment's project list was not resolved for this request (route ${c.req.routePath})`,
      },
      500,
    );
  }
  if (!resolved.ok) {
    return c.json(
      {
        error: "server_misconfigured",
        reason: `the deployment's project list is misconfigured: ${resolved.missing.join("; ")}`,
      },
      500,
    );
  }
  const project = findProject(
    resolved.list.projects,
    params.owner,
    params.repo,
  );
  if (!project) {
    const suffix =
      resolved.list.source === "file"
        ? ` (the list is ${PROJECTS_PATH} in ${projectId(resolved.list.anchor)}, read at ${resolved.list.sha})`
        : "";
    return c.json(
      {
        error: "not_found",
        reason: `${params.owner}/${params.repo} is not a project this deployment serves${suffix}`,
      },
      404,
    );
  }
  return project;
}

export function createApp(options: CreateAppOptions = {}): Hono {
  const app = new Hono();

  // The request scope every log line reads (node P2-N266,
  // specification §3): the Lambda context's own request identifier,
  // or null outside Lambda (every existing test, local dev), and the
  // project named in the path, for `/mcp` and `/view` alike — read
  // once here rather than at each of the many routes and checks that
  // might catch a failure. `place` starts as the matched route's own
  // pattern and is narrowed to the tool's name once `handleMcp` reads
  // one.
  app.use("*", (c, next) => {
    const requestId =
      (c.env as LambdaEnvBindings | undefined)?.lambdaContext?.awsRequestId ??
      null;
    return runWithRequestScope(
      {
        requestId,
        project: projectFromPath(c.req.path),
        place: c.req.routePath,
      },
      async () => {
        // Resolved once per request (node P6-N087, specification §3),
        // only for a path one of the five readers actually serves —
        // `/health` and `/` make no GitHub call either way.
        if (needsProjectList(c.req.path)) {
          setRequestProjectList(await resolveProjectList(options.projectList));
        }
        await next();
        // One `github-calls` line per request, `/mcp` and `/view`
        // alike (node P2-N289, criterion 1): after every call this
        // request's own work was going to make has already run.
        logGithubCalls();
      },
    );
  });

  const corsMiddleware = cors({
    origin: "*",
    allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
    allowHeaders: [
      "Content-Type",
      "Authorization",
      "mcp-session-id",
      "mcp-protocol-version",
    ],
    exposeHeaders: ["mcp-session-id", "mcp-protocol-version"],
  });
  // The web view is same-origin pages, not a cross-origin API: it gets
  // no CORS headers.
  app.use("*", (c, next) =>
    isViewPath(c.req.path) ? next() : corsMiddleware(c, next),
  );

  app.get("/health", (c) => {
    const identity = getServiceIdentity();
    return c.json({
      status: "ok",
      service: identity.service,
      version: identity.version,
      // The build commit `service_identity` already answers (node
      // P2-N229, criterion 15): a consumer repository's own check
      // reads it here, unauthenticated, to run the version that wrote
      // its plan rather than a hand-moved pin.
      commit: identity.commit,
      // Last seen on any GitHub call, never a call of its own (node
      // P2-N179, criterion 5).
      githubRateLimit: describeLastSeenGithubRateLimit(),
    });
  });

  // node P2-N309 — the bare address: outside /view, so no view guard
  // runs and no cookie is read or set, the same reasoning /health
  // above takes. The redirect is host-relative, so it names neither
  // the owner's domain nor the execute-api address — whichever the
  // reader arrived at keeps answering (the root ApiMapping carries no
  // path key, so one route key serves both).
  app.get("/", (c) => {
    return c.redirect("/view" + new URL(c.req.url).search, 302);
  });

  /** One of the service's own symptoms (P5-N113, criterion 6): an
   * error that escaped every registered tool's own handling (which
   * answers every refusal and every other thrown error alike as a
   * structured tool result, never this) and reached the transport,
   * answered to the caller as a generic failure. Recorded against the
   * project the call named, naming whatever `peekToolCall` could read
   * of the call, and the time. Never lets a failure here change what
   * the caller already got: logged and swallowed, the same guarantee
   * every post-commit check in `src/stateTools.ts` gives the write it
   * follows. */
  async function recordUnhandledError(
    project: Project,
    info: ToolCallInfo,
    err: unknown,
  ): Promise<void> {
    try {
      const { place, text, at } = buildUnhandledErrorEntry(info, err);
      await defaultStoreForProject(project).write(
        `unhandled error symptom recorded (${info.tool ?? "unknown"})`,
        (state) =>
          addImprovementEntry(
            state,
            { place, text, source: "service", session: "service" },
            at,
          ).event,
      );
    } catch (recordErr) {
      logServiceError("unhandled-error-symptom", recordErr, {
        project: `${project.owner}/${project.repo}`,
      });
    }
  }

  async function handleMcp(
    c: Context,
    params: { owner: string; repo: string },
  ): Promise<Response> {
    const resolved = resolveProject(c, params);
    if (resolved instanceof Response) return resolved;

    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // stateless: no session store
      enableJsonResponse: true, // single JSON response, not SSE
    });
    const server = createMcpServer({
      state: options.state,
      wake: options.wake,
      watch: options.watch,
      triager: options.triager,
      // `service_ops_read`'s own clients (node P2-N268): built here,
      // never inside src/view/ itself, for the same reason `held` and
      // `killedRequestsClient` below are — `getDefaultStackInfoClient`
      // reaches `@aws-sdk/client-cloudformation` and
      // `@aws-sdk/client-lambda` (test/viewSource.test.ts, V6/V17).
      opsRead: {
        logEventsClient:
          options.opsRead?.logEventsClient ?? getDefaultLogEventsClient(),
        logGroupName: options.opsRead?.logGroupName ?? defaultLogGroupName(),
        stackClient:
          options.opsRead?.stackClient ?? getDefaultStackInfoClient(),
        stackName: options.opsRead?.stackName ?? defaultStackName(),
        functionName: options.opsRead?.functionName ?? defaultFunctionName(),
      },
      lambdaQualifier: invokedQualifier(c),
      getRemainingTimeMs: remainingTimeMs(c),
      project: resolved,
    });
    const toolCallInfo = await peekToolCall(c.req.raw);
    getRequestScope().place = toolCallInfo.tool ?? c.req.routePath;
    await server.connect(transport);
    try {
      return await transport.handleRequest(c.req.raw);
    } catch (err) {
      // The log line (inside `mcpFaultResponse`) and the journal line
      // land before the improvement entry `recordUnhandledError` adds
      // (node P2-N266, specification §4): both are best-effort and
      // cost no state write, so the record survives even a request
      // killed during the heavier write that follows.
      const response = mcpFaultResponse(c, err);
      await appendServiceErrorJournalLine(
        (message, buildLine) =>
          defaultStoreForProject(resolved).appendJournalLine(
            message,
            buildLine,
          ),
        "mcp-dispatch",
        err,
        { project: `${resolved.owner}/${resolved.repo}` },
      );
      await recordUnhandledError(resolved, toolCallInfo, err);
      return response;
    } finally {
      await transport.close();
      await server.close();
    }
  }

  const authenticated = requireBearerToken(() => process.env.MCP_AUTH_TOKEN);

  app.all("/mcp/:owner/:repo", authenticated, (c) =>
    handleMcp(c, { owner: c.req.param("owner"), repo: c.req.param("repo") }),
  );

  // The bare `/mcp`, with no project segment, is retired (P2-N059):
  // still bearer-token authenticated, but refused — naming the
  // current address, that the called one is retired, and that the
  // caller should stop and tell the person, never a token or a
  // project (P2-N230 criterion 7, matching the not-served-project
  // refusal above in never naming a token or project).
  app.all("/mcp", authenticated, (c) =>
    c.json(
      {
        error: "retired",
        reason:
          "this address (/mcp) is retired; the current address is " +
          "/mcp/<owner>/<repo>. Stop and tell the person.",
      },
      404,
    ),
  );

  // The held state's writer (node P2-N025, C4; P2-N219): built here,
  // never inside src/view/ itself, because `getDefaultHeldStateWriter`
  // reaches DynamoDB and SQS, which the view's own module graph must
  // not (test/viewSource.test.ts, V6/V17). `options.view.held`, when a
  // test already gives one, wins — the same precedence every other
  // `options.view` field takes over its own production default.
  // The killed-request read's own log client (node P2-N267): built
  // here, never inside src/view/ itself, because `getDefaultLogEventsClient`
  // reaches `@aws-sdk/client-cloudwatch-logs`, which the view's own
  // module graph must not (test/viewSource.test.ts, V6/V17) — the same
  // reason `held` just above is built here rather than there.
  registerViewRoutes(app, {
    ...options.view,
    held: options.view?.held ?? getDefaultHeldStateWriter(),
    killedRequestsClient:
      options.view?.killedRequestsClient ?? getDefaultLogEventsClient(),
  });
  registerWebhookRoutes(app, options.webhook);

  return app;
}
