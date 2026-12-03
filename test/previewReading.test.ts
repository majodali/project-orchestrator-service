import { describe, expect, it } from "vitest";

import {
  PREVIEW_HTTP_TIMEOUT_MS,
  PREVIEW_REREAD_WAIT_SECONDS,
  boundReading,
  readPreview,
  type Reading,
} from "../src/previewReading.js";

/**
 * A reading (P2-N127): what `preview_read` and a verify claim's own
 * `preview[]` entry answer about a preview at one moment. Every
 * outbound call is one HTTP request, never thrown past the reading
 * itself — a failed leg is a `reason`, naming the leg and what it
 * answered, and the token never reaches the answer (criterion 11).
 */

const ENDPOINT = "https://preview.example.execute-api.us-west-2.amazonaws.com";
const PROJECT = "majodali/orchestrator-preview";
const SECRET = "project-orchestrator-service-preview/mcp-auth-token";
const TOKEN = "fake-preview-bearer-token";
const PR = "majodali/orchestrator-preview#7";
const NOW = new Date("2026-12-03T12:00:00.000Z");

function target() {
  return { endpoint: ENDPOINT, projectPath: PROJECT, tokenSecret: SECRET };
}

function runtime(fetchImpl: typeof fetch, getToken = async () => TOKEN) {
  return { getToken, fetchImpl, now: () => NOW };
}

function fakeFetch(opts: {
  health?: { status: number; body?: unknown };
  identity?: { commit: string; project?: string };
  call?: { result: unknown; isError?: boolean };
  identityError?: boolean;
}): typeof fetch {
  return (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/health")) {
      const h = opts.health ?? { status: 200, body: { status: "ok" } };
      return new Response(JSON.stringify(h.body ?? {}), { status: h.status });
    }
    if (url.includes("/mcp/")) {
      const body = JSON.parse(String(init?.body)) as {
        params: { name: string; arguments: Record<string, unknown> };
      };
      if (body.params.name === "service_identity") {
        if (opts.identityError) {
          return Response.json({
            result: {
              isError: true,
              content: [{ type: "text", text: "boom" }],
            },
          });
        }
        return Response.json({
          result: { structuredContent: opts.identity ?? { commit: "abc" } },
        });
      }
      return Response.json({
        result: {
          structuredContent: opts.call?.result,
          isError: opts.call?.isError ?? false,
        },
      });
    }
    throw new Error(`unexpected request: ${url}`);
  }) as typeof fetch;
}

describe("readPreview", () => {
  it("answers serves true when the identity's commit agrees with the expected commit", async () => {
    const commit = "f".repeat(40);
    const fetchImpl = fakeFetch({ identity: { commit } });
    const reading = await readPreview(target(), commit, PR, runtime(fetchImpl));
    expect(reading.serves).toBe(true);
    expect(reading.waitSeconds).toBeUndefined();
    expect(reading.identity).toEqual({ commit });
    expect(reading.health).toEqual({ http: 200, status: "ok" });
    expect(reading.expectedCommit).toBe(commit);
    expect(reading.endpoint).toBe(ENDPOINT);
    expect(reading.project).toBe(PROJECT);
    expect(reading.pullRequest).toBe(PR);
  });

  it("answers serves false, naming both commits and waitSeconds, when they disagree", async () => {
    const fetchImpl = fakeFetch({ identity: { commit: "a".repeat(40) } });
    const reading = await readPreview(
      target(),
      "b".repeat(40),
      PR,
      runtime(fetchImpl),
    );
    expect(reading.serves).toBe(false);
    expect(reading.waitSeconds).toBe(PREVIEW_REREAD_WAIT_SECONDS);
    expect(reading.identity?.commit).toBe("a".repeat(40));
    expect(reading.expectedCommit).toBe("b".repeat(40));
  });

  it("answers serves null when the expected commit is not known", async () => {
    const fetchImpl = fakeFetch({ identity: { commit: "a".repeat(40) } });
    const reading = await readPreview(target(), null, PR, runtime(fetchImpl));
    expect(reading.serves).toBeNull();
    expect(reading.waitSeconds).toBe(PREVIEW_REREAD_WAIT_SECONDS);
  });

  it("answers serves null when the identity leg failed", async () => {
    const fetchImpl = fakeFetch({ identityError: true });
    const reading = await readPreview(
      target(),
      "a".repeat(40),
      PR,
      runtime(fetchImpl),
    );
    expect(reading.serves).toBeNull();
    expect(reading.identity).toBeNull();
    expect(reading.reason).toContain("identity");
  });

  it("names the health leg's own failure, without failing the whole reading", async () => {
    const fetchImpl = (async (input: unknown) => {
      if (String(input).endsWith("/health")) {
        throw new Error("fetch failed: ECONNREFUSED");
      }
      return Response.json({
        result: { structuredContent: { commit: "a".repeat(40) } },
      });
    }) as typeof fetch;
    const reading = await readPreview(
      target(),
      "a".repeat(40),
      PR,
      runtime(fetchImpl),
    );
    expect(reading.health).toBeUndefined();
    expect(reading.reason).toContain("health");
    expect(reading.reason).toContain("ECONNREFUSED");
    // The other leg still ran independently.
    expect(reading.identity).toEqual({ commit: "a".repeat(40) });
  });

  it("names the identity leg's own failure when the token cannot be read, without the token itself", async () => {
    const fetchImpl = fakeFetch({ identity: { commit: "a".repeat(40) } });
    const reading = await readPreview(
      target(),
      "a".repeat(40),
      PR,
      runtime(fetchImpl, async () => {
        throw new Error(`secret ${SECRET}: access denied`);
      }),
    );
    expect(reading.identity).toBeNull();
    expect(reading.reason).toContain("identity");
    expect(reading.reason).not.toContain(TOKEN);
  });

  it("never carries the token in any field, including when the call failed", async () => {
    const fetchImpl = fakeFetch({ identityError: true });
    const reading = await readPreview(
      target(),
      "a".repeat(40),
      PR,
      runtime(fetchImpl),
    );
    expect(JSON.stringify(reading)).not.toContain(TOKEN);
  });

  it("makes one named call after the identity call, answering its result", async () => {
    const fetchImpl = fakeFetch({
      identity: { commit: "a".repeat(40) },
      call: { result: { ok: true } },
    });
    const reading = await readPreview(
      target(),
      "a".repeat(40),
      PR,
      runtime(fetchImpl),
      { name: "plan_read", arguments: {} },
    );
    expect(reading.call).toEqual({
      name: "plan_read",
      result: { ok: true },
      isError: false,
    });
  });

  it("sends the three headers and no initialize handshake, authenticated with the token (F3)", async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchImpl = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        headers: (init?.headers as Record<string, string>) ?? {},
      });
      if (url.endsWith("/health")) return Response.json({ status: "ok" });
      return Response.json({
        result: { structuredContent: { commit: "a".repeat(40) } },
      });
    }) as typeof fetch;
    await readPreview(target(), "a".repeat(40), PR, runtime(fetchImpl));
    const identityCall = calls.find((c) => c.url.includes("/mcp/"))!;
    expect(identityCall.headers["Content-Type"]).toBe("application/json");
    expect(identityCall.headers["Accept"]).toBe(
      "application/json, text/event-stream",
    );
    expect(identityCall.headers["Authorization"]).toBe(`Bearer ${TOKEN}`);
    expect(calls.map((c) => c.url)).toEqual([
      `${ENDPOINT}/health`,
      `${ENDPOINT}/mcp/${PROJECT}`,
    ]);
  });

  it("bounds every outbound call under PREVIEW_HTTP_TIMEOUT_MS", async () => {
    let sawSignal = false;
    const fetchImpl = (async (_input: unknown, init?: RequestInit) => {
      if (init?.signal) sawSignal = true;
      return Response.json({ status: "ok" });
    }) as typeof fetch;
    await readPreview(target(), null, PR, runtime(fetchImpl));
    expect(sawSignal).toBe(true);
    expect(PREVIEW_HTTP_TIMEOUT_MS).toBe(5000);
  });
});

describe("boundReading", () => {
  const BASE: Reading = {
    endpoint: ENDPOINT,
    project: PROJECT,
    pullRequest: PR,
    health: { http: 200, status: "ok" },
    identity: { commit: "a".repeat(40) },
    expectedCommit: "a".repeat(40),
    serves: true,
    takenAt: NOW.toISOString(),
  };

  it("answers the reading unchanged when it is within budget", () => {
    expect(boundReading(BASE, 16 * 1024)).toEqual(BASE);
  });

  it("cuts a named call's own result to fit, naming the cut in shortened", () => {
    const big: Reading = {
      ...BASE,
      call: {
        name: "task_next",
        result: { huge: "x".repeat(5000) },
        isError: false,
      },
    };
    const bounded = boundReading(big, 1024);
    expect(JSON.stringify(bounded).length).toBeLessThanOrEqual(1024 + 200);
    expect(bounded.shortened).toContain("named call's result");
  });
});
