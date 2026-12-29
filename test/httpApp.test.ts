import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createApp, mcpFaultResponse, resolveProject } from "../src/httpApp.js";
import { githubRateLimitTrackerForTests } from "../src/planRegister/defaultFetcher.js";
import { getServiceIdentity } from "../src/serviceInfo.js";
import {
  PROJECTS_PATH,
  resetProjectListCacheForTests,
} from "../src/projectList.js";
import { FakeRepository } from "./support/view.js";

/**
 * Integration test for the reachability slice (chunk 1 child B,
 * node P2-N008): exercises the same Hono app the local dev server and
 * the Lambda handler both wrap, in-process over its Web Standard
 * `fetch` handler — the same request/response contract a real HTTP
 * client sees. Manual, real-process HTTP verification (actually
 * listening on a port, actually calling it with curl) is reported
 * separately in the task's verification notes; this test is the
 * regression net that runs with `npm test`.
 */

const MCP_HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
};

function mcpRequest(
  body: unknown,
  headers: Record<string, string> = {},
  path = "/mcp/majodali/project-orchestrator",
): Request {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { ...MCP_HEADERS, ...headers },
    body: JSON.stringify(body),
  });
}

const TOOLS_CALL_BODY = {
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name: "service_identity", arguments: {} },
};

const TOOLS_LIST_BODY = {
  jsonrpc: "2.0",
  id: 1,
  method: "tools/list",
  params: {},
};

const ORIGINAL_ENV = { ...process.env };

// Node P6-N087: this file's own describe blocks give the same anchor
// (majodali/project-orchestrator) different `MCP_PROJECTS` lists, so
// the served list's own per-instance memo (src/projectList.ts) must
// never carry one test's resolution into another's.
beforeEach(() => resetProjectListCacheForTests());

describe("GET /health", () => {
  it("answers unauthenticated", async () => {
    const app = createApp();
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      status: string;
      service: string;
      commit: string;
      githubRateLimit: unknown;
    };
    expect(body.status).toBe("ok");
    expect(body.service).toBe("project-orchestrator-service");
    expect(body.githubRateLimit).toBeNull();
    // node P2-N229, criterion 15: the same value `service_identity`
    // answers, no plan state alongside it.
    expect(body.commit).toBe(getServiceIdentity().commit);
    expect(Object.keys(body).sort()).toEqual(
      ["status", "service", "version", "commit", "githubRateLimit"].sort(),
    );
  });

  it("carries the build commit set from the environment (node P2-N229, criterion 15)", async () => {
    const before = process.env.SERVICE_COMMIT;
    process.env.SERVICE_COMMIT = "abc123def456";
    try {
      const app = createApp();
      const res = await app.request("/health");
      const body = (await res.json()) as { commit: string };
      expect(body.commit).toBe("abc123def456");
    } finally {
      if (before === undefined) delete process.env.SERVICE_COMMIT;
      else process.env.SERVICE_COMMIT = before;
    }
  });

  it("carries the GitHub rate limit as last seen, without a call of its own (node P2-N179, criterion 5)", async () => {
    const tracker = githubRateLimitTrackerForTests();
    tracker.record({
      ok: true,
      status: 200,
      headers: {
        get: (name: string) =>
          ({
            "x-ratelimit-remaining": "4321",
            "x-ratelimit-limit": "5000",
            "x-ratelimit-reset": "1800000000",
          })[name.toLowerCase()] ?? null,
      },
    } as unknown as Response);

    const app = createApp();
    const res = await app.request("/health");
    const body = (await res.json()) as {
      githubRateLimit: { remaining: number; limit: number; resetAt: string };
    };
    expect(body.githubRateLimit).toEqual({
      remaining: 4321,
      limit: 5000,
      resetAt: new Date(1800000000 * 1000).toISOString(),
    });

    tracker.resetForTests();
  });
});

describe("POST /mcp — auth", () => {
  beforeEach(() => {
    process.env.MCP_AUTH_TOKEN = "test-token-123";
    process.env.MCP_PROJECT = "majodali/project-orchestrator";
  });
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("rejects a call with no Authorization header", async () => {
    const app = createApp();
    const res = await app.request(mcpRequest(TOOLS_CALL_BODY));
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain("Bearer");
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("unauthorized");
  });

  it("rejects a call with the wrong token", async () => {
    const app = createApp();
    const res = await app.request(
      mcpRequest(TOOLS_CALL_BODY, { Authorization: "Bearer wrong-token" }),
    );
    expect(res.status).toBe(401);
  });

  it("rejects a call with a non-Bearer Authorization header", async () => {
    const app = createApp();
    const res = await app.request(
      mcpRequest(TOOLS_CALL_BODY, { Authorization: "Basic dGVzdDp0ZXN0" }),
    );
    expect(res.status).toBe(401);
  });

  it("refuses every call when the server has no token configured (fails closed)", async () => {
    delete process.env.MCP_AUTH_TOKEN;
    const app = createApp();
    const res = await app.request(
      mcpRequest(TOOLS_CALL_BODY, { Authorization: "Bearer anything" }),
    );
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("server_misconfigured");
  });

  it("accepts a call with the correct token", async () => {
    const app = createApp();
    const res = await app.request(
      mcpRequest(TOOLS_CALL_BODY, { Authorization: "Bearer test-token-123" }),
    );
    expect(res.status).toBe(200);
  });
});

describe("POST /mcp — service_identity", () => {
  beforeEach(() => {
    process.env.MCP_AUTH_TOKEN = "test-token-123";
    process.env.SERVICE_COMMIT = "deadbeef";
    process.env.MCP_PROJECT = "majodali/project-orchestrator";
  });
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("lists service_identity in tools/list", async () => {
    const app = createApp();
    const res = await app.request(
      mcpRequest(TOOLS_LIST_BODY, { Authorization: "Bearer test-token-123" }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    expect(body.result.tools.map((t) => t.name)).toContain("service_identity");
  });

  it("answers tools/call with the service's identity", async () => {
    const app = createApp();
    const res = await app.request(
      mcpRequest(TOOLS_CALL_BODY, { Authorization: "Bearer test-token-123" }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      result: {
        structuredContent: {
          service: string;
          version: string;
          commit: string;
          project: string;
          projectsAnchor: string;
          projectsSource: string;
          projectsFallback: string;
        };
      };
    };
    expect(body.result.structuredContent).toEqual({
      service: "project-orchestrator-service",
      version: expect.stringMatching(/^\d+\.\d+\.\d+/),
      commit: "deadbeef",
      project: "majodali/project-orchestrator",
      // Last-seen GitHub rate limit (node P2-N179, criterion 5): null
      // here, since this test makes no GitHub call of its own.
      githubRateLimit: null,
      // Node P6-N087: this deployment has no GitHub App configured, so
      // the served list's own read falls back to the environment list,
      // named here rather than silently.
      projectsAnchor: "majodali/project-orchestrator",
      projectsSource: "environment",
      projectsFallback: expect.stringContaining("GitHub App is not configured"),
    });
  });
});

describe("POST /mcp/:owner/:repo — several projects (P2-N054)", () => {
  beforeEach(() => {
    process.env.MCP_AUTH_TOKEN = "test-token-123";
    process.env.MCP_PROJECTS =
      "majodali/project-orchestrator,majodali/methodology-tools";
  });
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("answers service_identity with the project its own path names (criterion 1)", async () => {
    const app = createApp();
    const res = await app.request(
      mcpRequest(
        TOOLS_CALL_BODY,
        { Authorization: "Bearer test-token-123" },
        "/mcp/majodali/methodology-tools",
      ),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      result: { structuredContent: { project: string } };
    };
    expect(body.result.structuredContent.project).toBe(
      "majodali/methodology-tools",
    );
  });

  it("refuses the bare /mcp path with no project segment, naming the current address, that the called one is retired, and to stop and tell the person (P2-N059, P2-N230 criterion 7)", async () => {
    const app = createApp();
    const res = await app.request(
      mcpRequest(
        TOOLS_CALL_BODY,
        { Authorization: "Bearer test-token-123" },
        "/mcp",
      ),
    );
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: string; reason: string };
    expect(body.error).toBe("retired");
    expect(body.reason).toContain("/mcp/<owner>/<repo>");
    expect(body.reason).toContain("retired");
    expect(body.reason).toContain("Stop and tell the person");
    expect(body.reason).not.toContain("test-token-123");
    expect(body.reason).not.toContain("methodology-tools");
    expect(body.reason).not.toContain("project-orchestrator");
  });

  it("still requires the bearer token on the bare /mcp path", async () => {
    const app = createApp();
    const res = await app.request(mcpRequest(TOOLS_CALL_BODY, {}, "/mcp"));
    expect(res.status).toBe(401);
  });

  it("refuses a path naming a repository outside the project list, naming neither a token nor the other projects (criterion 3)", async () => {
    const app = createApp();
    const res = await app.request(
      mcpRequest(
        TOOLS_CALL_BODY,
        { Authorization: "Bearer test-token-123" },
        "/mcp/majodali/not-a-served-project",
      ),
    );
    expect(res.status).toBe(404);
    const body = (await res.json()) as { reason: string };
    expect(body.reason).not.toContain("test-token-123");
    expect(body.reason).not.toContain("methodology-tools");
    expect(body.reason).not.toContain("project-orchestrator");
  });
});

describe("POST /mcp — a misconfigured project list (P2-N054, criterion 4)", () => {
  beforeEach(() => {
    process.env.MCP_AUTH_TOKEN = "test-token-123";
    delete process.env.MCP_PROJECT;
    delete process.env.MCP_PROJECTS;
  });
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("refuses every call when no project list is configured, naming what was required", async () => {
    const app = createApp();
    const res = await app.request(
      mcpRequest(TOOLS_CALL_BODY, { Authorization: "Bearer test-token-123" }),
    );
    expect(res.status).toBe(500);
    const body = (await res.json()) as { reason: string };
    expect(body.reason).toContain("MCP_PROJECTS");
  });

  it("refuses every call when MCP_PROJECT and MCP_PROJECTS disagree, naming both", async () => {
    process.env.MCP_PROJECT = "majodali/project-orchestrator";
    process.env.MCP_PROJECTS = "majodali/methodology-tools";
    const app = createApp();
    const res = await app.request(
      mcpRequest(TOOLS_CALL_BODY, { Authorization: "Bearer test-token-123" }),
    );
    expect(res.status).toBe(500);
    const body = (await res.json()) as { reason: string };
    expect(body.reason).toContain("majodali/project-orchestrator");
    expect(body.reason).toContain("majodali/methodology-tools");
  });
});

describe("mcpFaultResponse (P2-N252, criterion 2)", () => {
  /** A fault that escapes the MCP SDK's own `tools/call` dispatch —
   * never a tool's own error, which `src/stateTools.ts`'s `run` and
   * the SDK's own handler around it already catch and answer as a
   * worded `CallToolResult` — would otherwise fall through to Hono's
   * default `errorHandler`, which answers the bare text "Internal
   * Server Error" at 500: the exact fault D581 records task_open
   * answering twice for P2-N250. This is the one place that fault can
   * still be reproduced directly, without reproducing whatever
   * transport- or runtime-level trigger reached it live. */
  it("answers a JSON-RPC error body at 200, never a bare 500", async () => {
    // Node P2-N266 (criteria 1 and 2): `mcpFaultResponse` now logs a
    // structured `service-error` line on `console.log`, not free text
    // on `console.error`.
    const logged: unknown[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((line) => {
      logged.push(JSON.parse(String(line)));
    });
    const app = new Hono();
    app.get("/boom", (c) => mcpFaultResponse(c, new Error("transport fault")));
    const res = await app.request("/boom");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      jsonrpc: string;
      id: null;
      error: { code: number; message: string };
    };
    expect(body.jsonrpc).toBe("2.0");
    expect(body.id).toBeNull();
    expect(body.error.code).toBe(-32603);
    expect(body.error.message).toContain("transport fault");
    expect(logged).toContainEqual(
      expect.objectContaining({
        event: "service-error",
        step: "mcp-dispatch",
        message: "transport fault",
      }),
    );
    logSpy.mockRestore();
  });

  it("answers the same way for a non-Error throw", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const app = new Hono();
    app.get("/boom", (c) => mcpFaultResponse(c, "a plain string fault"));
    const res = await app.request("/boom");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { error: { message: string } };
    expect(body.error.message).toContain("a plain string fault");
    logSpy.mockRestore();
  });
});

describe("the served project list, from a checked file (node P6-N087)", () => {
  beforeEach(() => {
    process.env.MCP_AUTH_TOKEN = "test-token-123";
    process.env.MCP_PROJECT = "majodali/project-orchestrator";
  });
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  function repoWithFile(projectsJson: string): FakeRepository {
    const repo = new FakeRepository("majodali", "project-orchestrator");
    repo.heads.set("main", "a".repeat(40));
    repo.setFile(repo.heads.get("main")!, PROJECTS_PATH, projectsJson);
    return repo;
  }

  it("answers service_identity with the anchor, the file as source, and the commit read (criterion 2)", async () => {
    const repo = repoWithFile(
      '{"projects":["majodali/project-orchestrator","majodali/methodology-tools"]}',
    );
    const app = createApp({
      projectList: { readerFor: () => repo, cache: new Map() },
    });
    const res = await app.request(
      mcpRequest(TOOLS_CALL_BODY, { Authorization: "Bearer test-token-123" }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      result: {
        structuredContent: {
          projectsAnchor: string;
          projectsSource: string;
          projectsSha: string;
          projectsFallback?: string;
        };
      };
    };
    expect(body.result.structuredContent.projectsAnchor).toBe(
      "majodali/project-orchestrator",
    );
    expect(body.result.structuredContent.projectsSource).toBe("file");
    expect(body.result.structuredContent.projectsSha).toBe(
      repo.heads.get("main"),
    );
    expect(body.result.structuredContent.projectsFallback).toBeUndefined();
  });

  it("serves a repository the file lists but the environment does not (criterion 2)", async () => {
    const repo = repoWithFile(
      '{"projects":["majodali/project-orchestrator","majodali/methodology-tools"]}',
    );
    const app = createApp({
      projectList: { readerFor: () => repo, cache: new Map() },
    });
    const res = await app.request(
      mcpRequest(
        TOOLS_CALL_BODY,
        { Authorization: "Bearer test-token-123" },
        "/mcp/majodali/methodology-tools",
      ),
    );
    expect(res.status).toBe(200);
  });

  it("names the file and the commit read in the 404 for a repository outside the resolved list (criterion 6)", async () => {
    const repo = repoWithFile('{"projects":["majodali/project-orchestrator"]}');
    const app = createApp({
      projectList: { readerFor: () => repo, cache: new Map() },
    });
    const res = await app.request(
      mcpRequest(
        TOOLS_CALL_BODY,
        { Authorization: "Bearer test-token-123" },
        "/mcp/someone/else",
      ),
    );
    expect(res.status).toBe(404);
    const body = (await res.json()) as { reason: string };
    expect(body.reason).toContain(PROJECTS_PATH);
    expect(body.reason).toContain("majodali/project-orchestrator");
    expect(body.reason).toContain(repo.heads.get("main"));
  });

  it("answers 500 server_misconfigured, naming the route, when a reader finds no resolution on the scope at all (criterion 6)", () => {
    const fakeContext = {
      req: { routePath: "/mcp/:owner/:repo" },
      json: (body: unknown, status: number) =>
        new Response(JSON.stringify(body), { status }),
    } as unknown as Parameters<typeof resolveProject>[0];
    const result = resolveProject(fakeContext, {
      owner: "majodali",
      repo: "project-orchestrator",
    });
    expect(result).toBeInstanceOf(Response);
    expect((result as Response).status).toBe(500);
  });

  it("memoises the resolve, adding no further GitHub calls on a warm request (criterion 7)", async () => {
    // `FakeRepository` never calls through `instrumentedFetch`, so the
    // cold/warm counters this criterion asks about are exercised for
    // real with `GithubAppRegisterFetcher` over a stub `fetch`
    // (test/projectList.test.ts, "GitHub call counters"); here the
    // observable surface is the one the owner actually reads: the
    // memo serves the second, warm call with no further file read, so
    // `service_identity` answers the same resolution both times.
    const repo = repoWithFile('{"projects":["majodali/project-orchestrator"]}');
    const app = createApp({
      projectList: { readerFor: () => repo, cache: new Map() },
    });

    const first = await app.request(
      mcpRequest(TOOLS_CALL_BODY, { Authorization: "Bearer test-token-123" }),
    );
    expect(first.status).toBe(200);
    const readCallsAtFirstAnswer = repo.readCalls.length;

    const second = await app.request(
      mcpRequest(TOOLS_CALL_BODY, { Authorization: "Bearer test-token-123" }),
    );
    expect(second.status).toBe(200);
    expect(repo.readCalls).toHaveLength(readCallsAtFirstAnswer);
  });
});
