import { describe, expect, it } from "vitest";

import {
  isResettableProject,
  loadResettableProjects,
} from "../src/resettableProjects.js";

/**
 * `RESETTABLE_PROJECTS` (P2-N196, specification §4): read the same way
 * `MCP_PROJECTS` and `PREVIEW_DEPLOYS` are, but never required — an
 * absent or empty value means no project is resettable (criterion 11).
 */

describe("loadResettableProjects", () => {
  it("answers an empty list when RESETTABLE_PROJECTS is absent", () => {
    expect(loadResettableProjects({})).toEqual({ ok: true, projects: [] });
  });

  it("answers an empty list when RESETTABLE_PROJECTS is blank", () => {
    expect(loadResettableProjects({ RESETTABLE_PROJECTS: "   " })).toEqual({
      ok: true,
      projects: [],
    });
  });

  it("parses one item", () => {
    expect(
      loadResettableProjects({
        RESETTABLE_PROJECTS: "majodali/orchestrator-preview",
      }),
    ).toEqual({ ok: true, projects: ["majodali/orchestrator-preview"] });
  });

  it("parses several comma-separated items, trimmed", () => {
    const result = loadResettableProjects({
      RESETTABLE_PROJECTS: " majodali/a , majodali/b ",
    });
    expect(result).toEqual({
      ok: true,
      projects: ["majodali/a", "majodali/b"],
    });
  });

  it("refuses an item that is not owner/repo, naming it", () => {
    const result = loadResettableProjects({
      RESETTABLE_PROJECTS: "not-a-slash-shape",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.missing.join(" ")).toContain("RESETTABLE_PROJECTS");
      expect(result.missing.join(" ")).toContain("not-a-slash-shape");
    }
  });

  it("refuses a duplicate project, naming it", () => {
    const result = loadResettableProjects({
      RESETTABLE_PROJECTS: "majodali/a,majodali/a",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.missing.join(" ")).toContain("duplicate");
      expect(result.missing.join(" ")).toContain("majodali/a");
    }
  });
});

describe("isResettableProject", () => {
  it("is true for a project on the list", () => {
    expect(
      isResettableProject(
        ["majodali/orchestrator-preview"],
        "majodali",
        "orchestrator-preview",
      ),
    ).toBe(true);
  });

  it("is false for an empty list (production's default)", () => {
    expect(isResettableProject([], "majodali", "orchestrator-preview")).toBe(
      false,
    );
  });

  it("is false for a project outside the list", () => {
    expect(isResettableProject(["majodali/a"], "majodali", "b")).toBe(false);
  });
});
