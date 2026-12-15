import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";
import type {
  LogEventsClient,
  RawLogEvent,
} from "../src/model/killedRequests.js";
import type { StackInfoClient } from "../src/model/stackInfo.js";
import { FAKE_MCP_TOKEN, viewEnv } from "./support/view.js";

/**
 * `service_ops_read` wired through the real MCP transport (node
 * P2-N268): the tool is reachable by name, a call the schema does not
 * recognise is refused rather than thrown, and a deployment with no
 * log or stack client configured — every test, and `npm run dev` —
 * answers `refused` rather than reaching for a client that was never
 * built.
 */

const ORIGINAL_ENV = { ...process.env };

function fakeLogClient(events: readonly RawLogEvent[]): LogEventsClient {
  return {
    async filterLogEvents() {
      return { events };
    },
  };
}

function fakeStackClient(): StackInfoClient {
  return {
    describeStack: async () => ({ stackStatus: "UPDATE_COMPLETE" }),
    describeStackEvents: async () => [],
    getFunctionConfiguration: async () => ({ runtime: "nodejs22.x" }),
    getAlias: async (_f, aliasName) => ({
      functionVersion: aliasName === "live" ? "10" : "11",
    }),
  };
}

async function call(
  app: ReturnType<typeof createApp>,
  name: string,
  args: Record<string, unknown>,
) {
  const res = await app.request("/mcp/majodali/project-orchestrator", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${FAKE_MCP_TOKEN}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    result: {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
      content: Array<{ text: string }>;
    };
  };
  return body.result;
}

beforeEach(() => viewEnv());
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("service_ops_read", () => {
  it("lists the tool by name, among every other tool", async () => {
    const app = createApp();
    const res = await app.request("/mcp/majodali/project-orchestrator", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${FAKE_MCP_TOKEN}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      }),
    });
    const body = (await res.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    expect(body.result.tools.map((t) => t.name)).toContain("service_ops_read");
  });

  it("answers refused for subject log with no client configured — the service's own default outside Lambda", async () => {
    const app = createApp();
    const result = await call(app, "service_ops_read", {
      subject: "log",
      pattern: "errors",
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      subject: "log",
      ok: false,
      reason: "refused",
    });
  });

  it("refuses an unknown argument before any call is made", async () => {
    const app = createApp();
    const result = await call(app, "service_ops_read", {
      subject: "stack",
      query: "SELECT *",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('"query"');
  });

  it("refuses a subject outside log, request, stack", async () => {
    const app = createApp();
    const result = await call(app, "service_ops_read", { subject: "insights" });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("subject");
  });

  it("answers the log subject over the injected test client", async () => {
    const app = createApp({
      opsRead: {
        logEventsClient: fakeLogClient([
          {
            timestamp: 0,
            message: JSON.stringify({
              event: "write-step",
              step: "commit",
              ms: 3,
            }),
          },
        ]),
        logGroupName: "/aws/lambda/project-orchestrator-service",
        getRemainingTimeMs: () => Number.POSITIVE_INFINITY,
      },
    });
    const result = await call(app, "service_ops_read", {
      subject: "log",
      pattern: "writes",
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      subject: "log",
      ok: true,
    });
  });

  it("answers the stack subject over the injected test client", async () => {
    const app = createApp({
      opsRead: {
        stackClient: fakeStackClient(),
        stackName: "project-orchestrator-service",
        functionName: "project-orchestrator-service-McpFunction",
        getRemainingTimeMs: () => Number.POSITIVE_INFINITY,
      },
    });
    const result = await call(app, "service_ops_read", { subject: "stack" });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      subject: "stack",
      ok: true,
      stack: { status: "UPDATE_COMPLETE" },
      aliases: { live: "10", preprod: "11" },
    });
  });
});
