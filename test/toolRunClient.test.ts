import { describe, expect, it, vi } from "vitest";

import {
  GithubAppToolRun,
  ToolRunError,
} from "../src/planRegister/toolRunClient.js";

/**
 * The tool-run client's own App calls (P6-N007, child A2, criteria 1,
 * 3, 5 and 6): dispatch reads the dispatched ref's head commit, then
 * posts `workflow_dispatch` with exactly one input, `tool`; the
 * verdict is read by one listing of that workflow's runs for the
 * ref's head, with no poll.
 */

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("GithubAppToolRun.dispatch", () => {
  it("reads the ref's head commit, then dispatches with one input, tool", async () => {
    const calls: Array<{ method: string; path: string; body: unknown }> = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      calls.push({
        method: init?.method ?? "GET",
        path: url.pathname,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (url.pathname.endsWith("/branches/main")) {
        return jsonResponse({ commit: { sha: "f".repeat(40) } });
      }
      return new Response(null, { status: 204 });
    });
    const client = new GithubAppToolRun(
      async () => "fake-installation-token",
      fetchImpl,
    );
    const result = await client.dispatch({
      owner: "majodali",
      repo: "project-orchestrator-service",
      workflowFile: "ci.yml",
      ref: "main",
      toolInputText: '{"point":"beforeClose"}',
    });
    expect(result).toEqual({ refHeadSha: "f".repeat(40) });
    expect(calls).toEqual([
      {
        method: "GET",
        path: "/repos/majodali/project-orchestrator-service/branches/main",
        body: undefined,
      },
      {
        method: "POST",
        path: "/repos/majodali/project-orchestrator-service/actions/workflows/ci.yml/dispatches",
        body: { ref: "main", inputs: { tool: '{"point":"beforeClose"}' } },
      },
    ]);
  });

  it("names the repository, the permission and the workflow hint on a 403 or 404 reading the branch", async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () => new Response("not found", { status: 404 }),
    );
    const client = new GithubAppToolRun(async () => "token", fetchImpl);
    const err: ToolRunError = await client
      .dispatch({
        owner: "majodali",
        repo: "project-orchestrator-service",
        workflowFile: "ci.yml",
        ref: "main",
        toolInputText: "{}",
      })
      .catch((e: unknown) => e as ToolRunError);
    expect(err).toBeInstanceOf(ToolRunError);
    expect(err.status).toBe(404);
    expect(err.message).toContain("main");
    expect(err.message).toContain("Actions: Read and write");
    expect(err.message).toContain("workflow_dispatch");
  });

  it("names the workflow and the repository on a refused dispatch", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/branches/main")) {
        return jsonResponse({ commit: { sha: "f".repeat(40) } });
      }
      return new Response("no workflow_dispatch trigger", { status: 422 });
    });
    const client = new GithubAppToolRun(async () => "token", fetchImpl);
    const err: ToolRunError = await client
      .dispatch({
        owner: "majodali",
        repo: "project-orchestrator-service",
        workflowFile: "ci.yml",
        ref: "main",
        toolInputText: "{}",
      })
      .catch((e: unknown) => e as ToolRunError);
    expect(err.status).toBe(422);
    expect(err.message).toContain("ci.yml");
    expect(err.message).toContain("majodali/project-orchestrator-service");
    expect(err.body).toBe("no workflow_dispatch trigger");
  });
});

describe("GithubAppToolRun.readVerdict", () => {
  const BASE_INPUT = {
    owner: "majodali",
    repo: "project-orchestrator-service",
    workflowFile: "ci.yml",
    headSha: "f".repeat(40),
    dispatchedAt: new Date("2026-12-07T10:00:00Z"),
    identifier: "P1-N002:beforeClose:ci.yml@aaaaaaaaaaaa",
  };

  it("lists runs by head_sha and event=workflow_dispatch, with no poll (one call)", async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      calls.push(String(input));
      return jsonResponse({ workflow_runs: [] });
    });
    const client = new GithubAppToolRun(async () => "token", fetchImpl);
    const result = await client.readVerdict(BASE_INPUT);
    expect(result).toEqual({ state: "pending", found: false });
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!);
    expect(url.pathname).toBe(
      "/repos/majodali/project-orchestrator-service/actions/workflows/ci.yml/runs",
    );
    expect(url.searchParams.get("head_sha")).toBe("f".repeat(40));
    expect(url.searchParams.get("event")).toBe("workflow_dispatch");
    expect(url.searchParams.get("per_page")).toBe("100");
  });

  it("passes on a completed run whose conclusion is success", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        workflow_runs: [
          {
            html_url: "https://github.com/majodali/x/actions/runs/1",
            status: "completed",
            conclusion: "success",
            created_at: "2026-12-07T10:00:01Z",
            name: "CI",
          },
        ],
      }),
    );
    const client = new GithubAppToolRun(async () => "token", fetchImpl);
    const result = await client.readVerdict(BASE_INPUT);
    expect(result).toEqual({
      state: "passed",
      runUrl: "https://github.com/majodali/x/actions/runs/1",
    });
  });

  it("fails on any other completed conclusion, neutral and skipped among them", async () => {
    for (const conclusion of ["failure", "neutral", "skipped", "cancelled"]) {
      const fetchImpl = vi.fn<typeof fetch>(async () =>
        jsonResponse({
          workflow_runs: [
            {
              html_url: "https://github.com/majodali/x/actions/runs/1",
              status: "completed",
              conclusion,
              created_at: "2026-12-07T10:00:01Z",
              name: "CI",
            },
          ],
        }),
      );
      const client = new GithubAppToolRun(async () => "token", fetchImpl);
      const result = await client.readVerdict(BASE_INPUT);
      expect(result).toEqual({
        state: "failed",
        runUrl: "https://github.com/majodali/x/actions/runs/1",
        conclusion,
      });
    }
  });

  it("decides nothing (pending) for queued, in_progress, waiting, requested or pending status", async () => {
    for (const status of [
      "queued",
      "in_progress",
      "waiting",
      "requested",
      "pending",
    ]) {
      const fetchImpl = vi.fn<typeof fetch>(async () =>
        jsonResponse({
          workflow_runs: [
            {
              html_url: "https://github.com/majodali/x/actions/runs/1",
              status,
              conclusion: null,
              created_at: "2026-12-07T10:00:01Z",
              name: "CI",
            },
          ],
        }),
      );
      const client = new GithubAppToolRun(async () => "token", fetchImpl);
      const result = await client.readVerdict(BASE_INPUT);
      expect(result).toEqual({ state: "pending", found: true });
    }
  });

  it("never takes a run created before the dispatch", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        workflow_runs: [
          {
            html_url: "https://github.com/majodali/x/actions/runs/0",
            status: "completed",
            conclusion: "success",
            created_at: "2026-12-07T09:59:59Z",
            name: "CI",
          },
        ],
      }),
    );
    const client = new GithubAppToolRun(async () => "token", fetchImpl);
    const result = await client.readVerdict(BASE_INPUT);
    expect(result).toEqual({ state: "pending", found: false });
  });

  it("prefers a run whose display_title or name contains the identifier over a newer one", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        workflow_runs: [
          {
            html_url: "https://github.com/majodali/x/actions/runs/1",
            status: "completed",
            conclusion: "success",
            created_at: "2026-12-07T10:00:01Z",
            name: BASE_INPUT.identifier,
          },
          {
            html_url: "https://github.com/majodali/x/actions/runs/2",
            status: "completed",
            conclusion: "failure",
            created_at: "2026-12-07T10:00:05Z",
            name: "some other run",
          },
        ],
      }),
    );
    const client = new GithubAppToolRun(async () => "token", fetchImpl);
    const result = await client.readVerdict(BASE_INPUT);
    expect(result).toEqual({
      state: "passed",
      runUrl: "https://github.com/majodali/x/actions/runs/1",
    });
  });

  it("otherwise takes the newest eligible run", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        workflow_runs: [
          {
            html_url: "https://github.com/majodali/x/actions/runs/1",
            status: "completed",
            conclusion: "failure",
            created_at: "2026-12-07T10:00:01Z",
            name: "some other run",
          },
          {
            html_url: "https://github.com/majodali/x/actions/runs/2",
            status: "completed",
            conclusion: "success",
            created_at: "2026-12-07T10:00:05Z",
            name: "yet another run",
          },
        ],
      }),
    );
    const client = new GithubAppToolRun(async () => "token", fetchImpl);
    const result = await client.readVerdict(BASE_INPUT);
    expect(result).toEqual({
      state: "passed",
      runUrl: "https://github.com/majodali/x/actions/runs/2",
    });
  });

  it("names the repository and the workflow on a refused read", async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () => new Response("server error", { status: 500 }),
    );
    const client = new GithubAppToolRun(async () => "token", fetchImpl);
    const err: ToolRunError = await client
      .readVerdict(BASE_INPUT)
      .catch((e: unknown) => e as ToolRunError);
    expect(err).toBeInstanceOf(ToolRunError);
    expect(err.status).toBe(500);
    expect(err.message).toContain("ci.yml");
    expect(err.message).toContain("majodali/project-orchestrator-service");
  });
});
