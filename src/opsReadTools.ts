/**
 * `service_ops_read` (node P2-N268; the specification of P2-N262, §7):
 * the MCP tool over `./model/opsRead.ts`'s pure logic. The input
 * schema is deliberately permissive — every field `z.unknown()`, the
 * object itself `.passthrough()` — so an argument the schema does not
 * name reaches the handler rather than being stripped by Zod's own
 * default object parsing before `validateOpsReadArgs` can refuse it
 * by name (specification §7's seventh refusal case).
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { serviceOpsRead, validateOpsReadArgs } from "./model/opsRead.js";
import type { OpsReadDeps } from "./model/opsRead.js";

export type OpsReadToolOptions = OpsReadDeps;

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

const inputSchema = z
  .object({
    subject: z
      .unknown()
      .optional()
      .describe('Required. One of "log", "request", "stack".'),
    pattern: z
      .unknown()
      .optional()
      .describe(
        'Required for subject "log": one of "timeouts", "errors", "writes", ' +
          '"slow-writes", "reports", "github-calls" — a named filter, never ' +
          "free text.",
      ),
    window: z
      .unknown()
      .optional()
      .describe(
        'Subjects "log" and "request" only: "1h", "6h" or "24h"; default "24h".',
      ),
    limit: z
      .unknown()
      .optional()
      .describe(
        'Subject "log" only: events wanted, clamped to 200; default 50.',
      ),
    requestId: z
      .unknown()
      .optional()
      .describe(
        'Required for subject "request": a UUID, matched before use so it ' +
          "cannot carry filter syntax of its own.",
      ),
  })
  .passthrough();

export function registerOpsReadTools(
  server: McpServer,
  options: OpsReadToolOptions = {},
): void {
  server.registerTool(
    "service_ops_read",
    {
      title: "Read the service's own log and stack",
      description:
        "Answers fixed questions about the deployment's own project only, " +
        "over its own CloudWatch log group and its own CloudFormation " +
        "stack and Lambda function — named filter patterns and windows " +
        'over the log (subject "log"), every event for one request ' +
        '(subject "request"), or the stack\'s status, last failed ' +
        'events, and function and alias facts (subject "stack"). Takes ' +
        "no free-form query and no resource name: every subject, pattern " +
        "and window is one this tool names, never one the caller writes. " +
        "Writes nothing, and no session holds an AWS credential — the " +
        "function's own execution role makes the call. Bounded by fixed " +
        "caps (200 events, 200 characters an event, 40,000 in an answer, " +
        "10,000 ms or the request's own remaining budget, 24 hours back) " +
        "and an allowlist of shapes with a masking table, so nothing it " +
        "answers ever carries a secret value, a token, file content or " +
        "the account number.",
      inputSchema,
    },
    async (rawInput) => {
      const validated = validateOpsReadArgs(
        rawInput as Record<string, unknown>,
      );
      if (!validated.ok) return toolError(validated.message);
      const answer = await serviceOpsRead(validated.args, options);
      return ok(answer as unknown as Record<string, unknown>);
    },
  );
}
