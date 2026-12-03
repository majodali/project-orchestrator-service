import { describe, expect, it } from "vitest";

import {
  findPreviewDeploy,
  loadPreviewDeploys,
} from "../src/previewDeploys.js";

/**
 * The service's own preview-dispatch configuration (P2-N074, criterion
 * 4): `PREVIEW_DEPLOYS`, read the same way `MCP_PROJECTS` is
 * (src/projects.ts), but never required — an absent value means no
 * repository has a preview configured (criterion 6).
 */

describe("loadPreviewDeploys", () => {
  it("answers an empty list when PREVIEW_DEPLOYS is absent", () => {
    expect(loadPreviewDeploys({})).toEqual({ ok: true, deploys: [] });
  });

  it("answers an empty list when PREVIEW_DEPLOYS is blank", () => {
    expect(loadPreviewDeploys({ PREVIEW_DEPLOYS: "   " })).toEqual({
      ok: true,
      deploys: [],
    });
  });

  it("parses one item", () => {
    const result = loadPreviewDeploys({
      PREVIEW_DEPLOYS:
        "majodali/project-orchestrator-service|.github/workflows/preview.yml|https://example.execute-api.us-west-2.amazonaws.com",
    });
    expect(result).toEqual({
      ok: true,
      deploys: [
        {
          owner: "majodali",
          repo: "project-orchestrator-service",
          workflowFile: ".github/workflows/preview.yml",
          endpoint: "https://example.execute-api.us-west-2.amazonaws.com",
        },
      ],
    });
  });

  it("parses several comma-separated items, trimmed", () => {
    const result = loadPreviewDeploys({
      PREVIEW_DEPLOYS:
        " majodali/a|w1.yml|https://a.example , majodali/b|w2.yml|https://b.example ",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.deploys.map((d) => d.repo)).toEqual(["a", "b"]);
    }
  });

  it("refuses an item with the wrong number of fields, naming it", () => {
    const result = loadPreviewDeploys({
      PREVIEW_DEPLOYS: "majodali/project-orchestrator-service|preview.yml",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.missing.join(" ")).toContain("PREVIEW_DEPLOYS");
      expect(result.missing.join(" ")).toContain(
        "majodali/project-orchestrator-service|preview.yml",
      );
    }
  });

  it("refuses an item whose repository is not owner/repo", () => {
    const result = loadPreviewDeploys({
      PREVIEW_DEPLOYS: "not-a-slash-shape|preview.yml|https://example.com",
    });
    expect(result.ok).toBe(false);
  });

  it("refuses an item with an empty workflow file or endpoint", () => {
    expect(
      loadPreviewDeploys({
        PREVIEW_DEPLOYS: "majodali/a||https://example.com",
      }).ok,
    ).toBe(false);
    expect(
      loadPreviewDeploys({
        PREVIEW_DEPLOYS: "majodali/a|preview.yml|",
      }).ok,
    ).toBe(false);
  });

  it("parses a fourth and fifth field as the token secret and project path pair (P2-N127)", () => {
    const result = loadPreviewDeploys({
      PREVIEW_DEPLOYS:
        "majodali/project-orchestrator-service|.github/workflows/preview.yml|https://example.execute-api.us-west-2.amazonaws.com|project-orchestrator-service-preview/mcp-auth-token|majodali/orchestrator-preview",
    });
    expect(result).toEqual({
      ok: true,
      deploys: [
        {
          owner: "majodali",
          repo: "project-orchestrator-service",
          workflowFile: ".github/workflows/preview.yml",
          endpoint: "https://example.execute-api.us-west-2.amazonaws.com",
          tokenSecret: "project-orchestrator-service-preview/mcp-auth-token",
          projectPath: "majodali/orchestrator-preview",
        },
      ],
    });
  });

  it("refuses an item with exactly four fields", () => {
    const result = loadPreviewDeploys({
      PREVIEW_DEPLOYS:
        "majodali/a|w.yml|https://example.com|project-orchestrator-service-preview/mcp-auth-token",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.missing.join(" ")).toContain("PREVIEW_DEPLOYS");
    }
  });

  it("refuses a five-field item with the token secret blank", () => {
    const result = loadPreviewDeploys({
      PREVIEW_DEPLOYS: "majodali/a|w.yml|https://example.com||majodali/b",
    });
    expect(result.ok).toBe(false);
  });

  it("refuses a five-field item with the project path blank", () => {
    const result = loadPreviewDeploys({
      PREVIEW_DEPLOYS:
        "majodali/a|w.yml|https://example.com|project-orchestrator-service-preview/mcp-auth-token|",
    });
    expect(result.ok).toBe(false);
  });

  it("refuses a five-field item whose project path is not owner/repo", () => {
    const result = loadPreviewDeploys({
      PREVIEW_DEPLOYS:
        "majodali/a|w.yml|https://example.com|project-orchestrator-service-preview/mcp-auth-token|not-a-slash-shape",
    });
    expect(result.ok).toBe(false);
  });

  it("refuses a duplicate repository, naming it", () => {
    const result = loadPreviewDeploys({
      PREVIEW_DEPLOYS:
        "majodali/a|w1.yml|https://a.example,majodali/a|w2.yml|https://a2.example",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.missing.join(" ")).toContain("duplicate");
      expect(result.missing.join(" ")).toContain("majodali/a");
    }
  });
});

describe("findPreviewDeploy", () => {
  it("finds the repository's preview", () => {
    const deploys = [
      {
        owner: "majodali",
        repo: "project-orchestrator-service",
        workflowFile: "preview.yml",
        endpoint: "https://example.com",
      },
    ];
    expect(
      findPreviewDeploy(deploys, "majodali", "project-orchestrator-service"),
    ).toBe(deploys[0]);
  });

  it("answers undefined for a repository outside the list", () => {
    expect(findPreviewDeploy([], "majodali", "scratch")).toBeUndefined();
  });
});
