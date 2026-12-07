import { describe, expect, it } from "vitest";

import { buildUnhandledErrorEntry, peekToolCall } from "../src/httpApp.js";

/**
 * One of the service's own symptoms (P5-N113, criterion 6): an error
 * that escapes every registered tool's own handling and reaches the
 * transport, answered to the caller as a generic failure rather than
 * a structured refusal. These two pure pieces are what
 * `recordUnhandledError` (src/httpApp.ts) builds its entry from; the
 * I/O around them (the store, the transport's own catch) is the part
 * no unit test can force the SDK into failing inside.
 */

function toolCallRequest(body: unknown): Request {
  return new Request("http://localhost/mcp/majodali/project-orchestrator", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("peekToolCall", () => {
  it("reads the tool name and common identifying arguments from a tools/call request", async () => {
    const info = await peekToolCall(
      toolCallRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "task_open",
          arguments: { nodeId: "P5-N113", step: "execute", session: "cse_1" },
        },
      }),
    );
    expect(info).toEqual({
      tool: "task_open",
      nodeId: "P5-N113",
      taskId: undefined,
      step: "execute",
    });
  });

  it("reads taskId for a call that names one instead of a node", async () => {
    const info = await peekToolCall(
      toolCallRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "task_close",
          arguments: { taskId: "T001", status: "closed", summary: "Done." },
        },
      }),
    );
    expect(info).toEqual({
      tool: "task_close",
      nodeId: undefined,
      taskId: "T001",
      step: undefined,
    });
  });

  it("answers {} for anything but a tools/call request, and for a body that fails to parse", async () => {
    expect(
      await peekToolCall(
        toolCallRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      ),
    ).toEqual({});
    expect(
      await peekToolCall(
        new Request("http://localhost/mcp/majodali/project-orchestrator", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "not json",
        }),
      ),
    ).toEqual({});
  });

  it("leaves the request body readable in full for a later read (never consumes it)", async () => {
    const body = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "task_open", arguments: { nodeId: "P5-N113" } },
    };
    const req = toolCallRequest(body);
    await peekToolCall(req);
    expect(await req.json()).toEqual(body);
  });
});

describe("buildUnhandledErrorEntry", () => {
  const now = () => new Date("2026-12-07T04:30:00Z");

  it("names the node, the step and the time when the call carried a nodeId", () => {
    const entry = buildUnhandledErrorEntry(
      { tool: "task_open", nodeId: "P5-N113", step: "execute" },
      new Error("boom"),
      now,
    );
    expect(entry.place).toEqual({ node: "P5-N113" });
    expect(entry.at).toBe("2026-12-07T04:30:00.000Z");
    expect(entry.text).toContain("task_open on P5-N113 (execute)");
    expect(entry.text).toContain("2026-12-07T04:30:00.000Z");
    expect(entry.text).toContain("boom");
  });

  it("falls back to the taskId when no nodeId was read", () => {
    const entry = buildUnhandledErrorEntry(
      { tool: "task_close", taskId: "T001" },
      new Error("boom"),
      now,
    );
    expect(entry.place).toEqual({ task: "T001" });
    expect(entry.text).toContain("task_close on T001");
  });

  it('falls back to the tool\'s own name with neither, and to "mcp" with no tool either', () => {
    expect(
      buildUnhandledErrorEntry({ tool: "node_add" }, new Error("boom"), now)
        .place,
    ).toEqual({ tool: "node_add" });
    expect(buildUnhandledErrorEntry({}, new Error("boom"), now).place).toEqual({
      tool: "mcp",
    });
    expect(buildUnhandledErrorEntry({}, new Error("boom"), now).text).toContain(
      "an MCP call",
    );
  });

  it("never carries a node whose shape is not a real node identifier", () => {
    const entry = buildUnhandledErrorEntry(
      { tool: "task_open", nodeId: "not-a-node-id" },
      new Error("boom"),
      now,
    );
    expect(entry.place).toEqual({ tool: "task_open" });
  });

  it("truncates to the improvement entry's own character bound, and reads a non-Error thrown value as a string", () => {
    const entry = buildUnhandledErrorEntry(
      { tool: "task_open", nodeId: "P5-N113" },
      "a".repeat(500),
      now,
    );
    expect(entry.text.length).toBeLessThanOrEqual(240);
    expect(entry.text).toContain("aaaa");
  });
});
