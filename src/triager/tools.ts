/**
 * The triager's one tool (P2-N211): `task_check_quiet`, mirroring
 * `src/watch/tools.ts`'s `watch_check_quiet`. The write path's own
 * `task-quiet` general event (`src/triager/decide.ts`,
 * `src/triager/run.ts`'s `runTriagerCheck`) already raises a quiet
 * task whenever some other write anywhere in the plan happens to
 * trigger a check; this tool is the guaranteed, timer-based backstop
 * criterion 4 also asks for — nothing is written while a task sits
 * quiet, so nothing otherwise guarantees it is seen within the hour.
 * Meant for the triager's own hourly Schedule-triggered session to
 * call directly, never to fire a second triager session for a
 * condition it is already running to triage.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import {
  getDefaultCommitReader,
  getDefaultGitWriter,
} from "../planRegister/defaultFetcher.js";
import { getDefaultVersionMarker } from "../marker/default.js";
import { StateStore } from "../model/store.js";
import { defaultTriagerRuntime } from "./default.js";
import { runTaskQuietCheck, type TriagerRuntime } from "./run.js";

export interface TriagerToolOptions {
  /** Test-only: the store over a fake repository. Production builds
   * one over the GitHub App. */
  store?: StateStore;
  /** Test-only: the triager check's runtime (settings reader). This
   * tool never calls `getToken` or `fire` — it does not start a second
   * triager session. Production builds one from `project`. */
  runtime?: TriagerRuntime;
  now?: () => Date;
  /** The project this server's endpoint path resolved to; required in
   * production, where `store` and `runtime` are built from it. */
  project?: { owner: string; repo: string };
}

type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

function ok(structuredContent: Record<string, unknown>): ToolResult {
  return {
    content: [
      { type: "text", text: JSON.stringify(structuredContent, null, 2) },
    ],
    structuredContent,
  };
}

function toolError(text: string): ToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

export function registerTriagerTools(
  server: McpServer,
  options: TriagerToolOptions = {},
): void {
  const now = options.now ?? (() => new Date());

  const requireProject = (): { owner: string; repo: string } => {
    if (!options.project) {
      throw new Error(
        "registerTriagerTools: no project resolved (internal error — the route must resolve a project before building the server)",
      );
    }
    return options.project;
  };

  const store = (): StateStore =>
    options.store ??
    (() => {
      const { owner, repo } = requireProject();
      return new StateStore({
        reader: getDefaultCommitReader(owner, repo),
        writer: getDefaultGitWriter(owner, repo),
        now,
        marker: getDefaultVersionMarker(),
      });
    })();

  const runtime = (): TriagerRuntime =>
    options.runtime ?? defaultTriagerRuntime(requireProject(), now);

  server.registerTool(
    "task_check_quiet",
    {
      title: "Evaluate the quiet-task condition",
      description:
        "Evaluates every open task against how long it has gone unwritten " +
        "(no task, node or decision write under it), recording one " +
        "`task-quiet-raised` journal line for each newly-quiet task — not " +
        "raised again until it writes or a longer time passes (P2-N211). " +
        "Meant for the triager's own hourly Schedule-triggered session to " +
        "call: the one condition the write path alone cannot guarantee " +
        "within the hour, since nothing is written while a task sits " +
        "quiet. A no-op while the triager is off. Answers each task just " +
        "raised: its id, node, step, session and minutes quiet.",
      inputSchema: {},
    },
    async () => {
      try {
        const quiet = await runTaskQuietCheck(store(), runtime());
        return ok({ quiet });
      } catch (err) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );
}
