/**
 * The MCP server: `service_identity`, the state tools of
 * src/stateTools.ts, which read and write orchestration/state.json of
 * the coordinating repository through the installed GitHub App (the
 * rebuild plan, milestone 3); the wake tools of src/wake/tool.ts
 * (P5-N043); and the watch tools of src/watch/tools.ts (P5-N043),
 * which write only the journal. Nothing else holds state: no lease,
 * no table.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { getServiceIdentity } from "./serviceInfo.js";
import type { InvokedQualifierInfo } from "./serviceInfo.js";
import { describeLastSeenGithubRateLimit } from "./planRegister/defaultFetcher.js";
import { getRequestProjectList } from "./model/requestScope.js";
import { projectId } from "./projects.js";
import { SERVER_INSTRUCTIONS, registerStateTools } from "./stateTools.js";
import type { StateToolsOptions } from "./stateTools.js";
import { registerWakeTools } from "./wake/tool.js";
import type { WakeToolOptions } from "./wake/tool.js";
import { registerWatchTools } from "./watch/tools.js";
import type { WatchToolOptions } from "./watch/tools.js";
import { registerTriagerTools } from "./triager/tools.js";
import type { TriagerToolOptions } from "./triager/tools.js";
import { registerOpsReadTools } from "./opsReadTools.js";
import type { OpsReadToolOptions } from "./opsReadTools.js";

const identityOutputShape = {
  service: z.string().describe("The service's own name."),
  version: z.string().describe("The service's own version (package.json)."),
  commit: z
    .string()
    .describe(
      'The git commit this deployment was built from, or "unknown" for an unbuilt local run.',
    ),
  project: z
    .string()
    .describe(
      "The project this request's endpoint path resolved to, owner/repo.",
    ),
  invokedQualifier: z
    .string()
    .optional()
    .describe(
      'The Lambda alias this request was invoked through ("live" / "preprod" / "$LATEST"). ' +
        "Absent when this process is not running under Lambda at all.",
    ),
  githubRateLimit: z
    .object({
      remaining: z.number(),
      limit: z.number(),
      resetAt: z.string(),
    })
    .nullable()
    .describe(
      "GitHub's installation rate limit as last seen on any call, read " +
        "without a GitHub call of its own; null before any call has answered " +
        "with the headers (node P2-N179).",
    ),
  projectsAnchor: z
    .string()
    .optional()
    .describe(
      "The repository the served project list is read from, owner/repo " +
        "(node P6-N087): the first item of MCP_PROJECTS/MCP_PROJECT, always " +
        "served whether or not orchestration/projects.json there lists it.",
    ),
  projectsSource: z
    .enum(["file", "environment"])
    .optional()
    .describe(
      '"file" when orchestration/projects.json in the anchor supplied the ' +
        'served list; "environment" when it is absent, malformed and ' +
        "refused, or unreadable and fallen back from (node P6-N087).",
    ),
  projectsSha: z
    .string()
    .optional()
    .describe(
      "The commit orchestration/projects.json was read at, when " +
        'projectsSource is "file" (node P6-N087). Absent otherwise.',
    ),
  projectsFallback: z
    .string()
    .optional()
    .describe(
      "Why the environment list stands although a read of " +
        "orchestration/projects.json was attempted (node P6-N087). Absent " +
        "unless a read failed for a reason other than the file being absent.",
    ),
} as const;

const identityOutputSchema = z.object(identityOutputShape);

export interface CreateMcpServerOptions {
  /** Test-only: the state tools' store and clock. */
  state?: StateToolsOptions;
  /** Test-only: the wake tools' mailbox comment client (P5-N043). */
  wake?: WakeToolOptions;
  /** Test-only: the watch tools' store and runtime (P5-N043). */
  watch?: WatchToolOptions;
  /** Test-only: the triager's own tool's store and runtime (P2-N211). */
  triager?: TriagerToolOptions;
  /** Test-only: `service_ops_read`'s own log and stack clients (node
   * P2-N268). Production builds both from the Lambda environment
   * (src/httpApp.ts); absent outside Lambda, where the tool answers
   * `refused` rather than reaching for a client that was never
   * built. */
  opsRead?: OpsReadToolOptions;
  /** The invoked Lambda qualifier, forwarded into `service_identity`;
   * undefined outside Lambda. */
  lambdaQualifier?: InvokedQualifierInfo;
  /** The project this server's endpoint path resolved to (P2-N054,
   * design 1, S2): `service_identity` answers it, and it is forwarded
   * into the state tools so their default clients read and write that
   * repository. Absent only in a test that supplies its own store and
   * pull request client. */
  project?: { owner: string; repo: string };
  /** The caller's own remaining time, forwarded into the state tools'
   * post-commit checks (P2-N171, criterion 1): production wraps the
   * Lambda context's `getRemainingTimeInMillis` (src/httpApp.ts);
   * absent outside Lambda. */
  getRemainingTimeMs?: () => number;
}

export const TOOL_NAMES = [
  "service_identity",
  "plan_read",
  "open_decisions",
  "preview_read",
  "node_update",
  "node_add",
  "node_remove",
  "task_next",
  "task_open",
  "task_close",
  "task_cost",
  "decision_open",
  "decision_close",
  "wake_mailbox_probe",
  "watch_set",
  "watch_list",
  "watch_cancel",
  "watch_check_quiet",
  "task_check_quiet",
  "service_ops_read",
] as const;

export function createMcpServer(
  options: CreateMcpServerOptions = {},
): McpServer {
  const server = new McpServer(
    {
      name: "project-orchestrator-service",
      version: getServiceIdentity().version,
    },
    { instructions: SERVER_INSTRUCTIONS },
  );

  server.registerTool(
    "service_identity",
    {
      title: "Service identity",
      description:
        "Returns this service's own name, version, build commit, and configured " +
        "project — the proof that a session can reach the deployed, authenticated " +
        "MCP server at all. Carries no plan state.",
      inputSchema: {},
      outputSchema: identityOutputShape,
    },
    () => {
      const identity = getServiceIdentity(
        process.env,
        options.lambdaQualifier,
        options.project
          ? `${options.project.owner}/${options.project.repo}`
          : undefined,
      );
      const resolvedProjectList = getRequestProjectList();
      const projectListFields =
        resolvedProjectList && resolvedProjectList.ok
          ? {
              projectsAnchor: projectId(resolvedProjectList.list.anchor),
              projectsSource: resolvedProjectList.list.source,
              ...(resolvedProjectList.list.sha !== null
                ? { projectsSha: resolvedProjectList.list.sha }
                : {}),
              ...(resolvedProjectList.list.fallback !== null
                ? { projectsFallback: resolvedProjectList.list.fallback }
                : {}),
            }
          : {};
      const structuredContent = identityOutputSchema.parse({
        ...identity,
        githubRateLimit: describeLastSeenGithubRateLimit(),
        ...projectListFields,
      });
      return {
        content: [
          { type: "text", text: JSON.stringify(structuredContent, null, 2) },
        ],
        structuredContent,
      };
    },
  );

  registerStateTools(server, {
    ...options.state,
    project: options.state?.project ?? options.project,
    getRemainingTimeMs:
      options.state?.getRemainingTimeMs ?? options.getRemainingTimeMs,
  });

  registerWakeTools(server, options.wake);

  registerWatchTools(server, {
    ...options.watch,
    project: options.watch?.project ?? options.project,
  });

  registerTriagerTools(server, {
    ...options.triager,
    project: options.triager?.project ?? options.project,
  });

  registerOpsReadTools(server, {
    ...options.opsRead,
    getRemainingTimeMs:
      options.opsRead?.getRemainingTimeMs ?? options.getRemainingTimeMs,
  });

  return server;
}
