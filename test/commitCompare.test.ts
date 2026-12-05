import { describe, expect, it, vi } from "vitest";

import { GithubAppCommitComparer } from "../src/planRegister/commitCompare.js";

/**
 * The compare-commits client the mirror's divergence report (node
 * P2-N192, criteria 15 and 16) names changed paths through: GitHub's
 * own `compare` endpoint, read through the installed App's token like
 * every other client in src/planRegister/.
 */

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);

describe("GithubAppCommitComparer", () => {
  it("names the paths GitHub's compare lists between the two commits", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      expect(url.pathname).toBe(
        `/repos/majodali/project-orchestrator-service/compare/${BASE}...${HEAD}`,
      );
      expect((init?.headers as Record<string, string>).Authorization).toBe(
        "Bearer fake-token",
      );
      return Response.json({
        files: [
          { filename: "orchestration/state.json" },
          { filename: "docs/backlog.md" },
        ],
      });
    });
    const comparer = new GithubAppCommitComparer(
      async () => "fake-token",
      fetchImpl,
    );

    const paths = await comparer.changedPaths(
      "majodali",
      "project-orchestrator-service",
      BASE,
      HEAD,
    );

    expect(paths).toEqual(["orchestration/state.json", "docs/backlog.md"]);
  });

  it("answers no paths when GitHub's compare lists none", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json({ files: [] }),
    );
    const comparer = new GithubAppCommitComparer(
      async () => "fake-token",
      fetchImpl,
    );

    expect(
      await comparer.changedPaths(
        "majodali",
        "project-orchestrator-service",
        BASE,
        BASE,
      ),
    ).toEqual([]);
  });

  it("throws naming the two commits and the repository on a failed compare", async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () => new Response("not found", { status: 404 }),
    );
    const comparer = new GithubAppCommitComparer(
      async () => "fake-token",
      fetchImpl,
    );

    await expect(
      comparer.changedPaths(
        "majodali",
        "project-orchestrator-service",
        BASE,
        HEAD,
      ),
    ).rejects.toThrow(/majodali\/project-orchestrator-service.*HTTP 404/);
  });
});
