import { describe, expect, it, vi } from "vitest";

import {
  GithubAppRerunFailedRun,
  RerunFailedRunError,
} from "../src/planRegister/rerunFailedRun.js";

/**
 * The `rerun-failed-run` operation's own App call (node P2-N234): the
 * dispatcher's real HTTP shape, with a stubbed `fetch` standing in for
 * GitHub (the specification of p2-n223-aws-operations.md, criterion
 * 11's "a test with the dispatcher stubbed").
 */

describe("GithubAppRerunFailedRun", () => {
  it("POSTs rerun-failed-jobs for the named run, through the App's own token, and answers GitHub's status", async () => {
    const calls: Array<{
      method: string;
      path: string;
      headers: Record<string, string>;
    }> = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      calls.push({
        method: init?.method ?? "GET",
        path: url.pathname,
        headers: Object.fromEntries(
          new Headers(init?.headers).entries(),
        ) as Record<string, string>,
      });
      return new Response(null, { status: 201 });
    });
    const client = new GithubAppRerunFailedRun(
      async () => "fake-installation-token",
      fetchImpl,
    );
    const result = await client.rerun(
      "majodali",
      "project-orchestrator-service",
      "47214781659",
    );
    expect(result).toEqual({ status: 201 });
    expect(calls).toEqual([
      {
        method: "POST",
        path: "/repos/majodali/project-orchestrator-service/actions/runs/47214781659/rerun-failed-jobs",
        headers: expect.objectContaining({
          authorization: "Bearer fake-installation-token",
          "x-github-api-version": "2022-11-28",
        }),
      },
    ]);
  });

  it("names the run, the repository and the permission hint on a 403 or 404, with GitHub's body", async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () => new Response("no access", { status: 403 }),
    );
    const client = new GithubAppRerunFailedRun(
      async () => "fake-installation-token",
      fetchImpl,
    );
    const err: RerunFailedRunError = await client
      .rerun("majodali", "project-orchestrator-service", "1")
      .catch((e: unknown) => e as RerunFailedRunError);
    expect(err).toBeInstanceOf(RerunFailedRunError);
    expect(err.status).toBe(403);
    expect(err.body).toBe("no access");
    expect(err.message).toContain("run 1");
    expect(err.message).toContain("Actions: Read and write");
  });

  it("names a failure outside 403/404 with no permission hint", async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () => new Response("server error", { status: 500 }),
    );
    const client = new GithubAppRerunFailedRun(
      async () => "fake-installation-token",
      fetchImpl,
    );
    const err: RerunFailedRunError = await client
      .rerun("majodali", "project-orchestrator-service", "1")
      .catch((e: unknown) => e as RerunFailedRunError);
    expect(err.status).toBe(500);
    expect(err.message).not.toContain("Actions: Read and write");
  });
});
