import { describe, expect, it } from "vitest";

import {
  DEFAULT_IMPROVE_SETTINGS,
  DEFAULT_MINIMUM_PER_CELL,
  DEFAULT_REVIEW_INTERVAL_DAYS,
  parseImproveSettings,
} from "../src/improve/settings.js";

/**
 * The `improve` section of `orchestration/orchestrator.json` (P5-N101,
 * child 5): absent, malformed or wrongly typed all read as the
 * defaults, the same way `src/measure/settings.ts` and the other
 * settings sections read their own. Never throws.
 */

describe("parseImproveSettings", () => {
  it("reads the defaults when the file does not exist", () => {
    expect(parseImproveSettings(null)).toEqual(DEFAULT_IMPROVE_SETTINGS);
    expect(DEFAULT_IMPROVE_SETTINGS.causeParent).toBeNull();
  });

  it("reads the defaults when the text is not JSON", () => {
    expect(parseImproveSettings("not json")).toEqual(DEFAULT_IMPROVE_SETTINGS);
  });

  it("reads the defaults when the file carries no improve section", () => {
    expect(parseImproveSettings(JSON.stringify({ fire: {} }))).toEqual(
      DEFAULT_IMPROVE_SETTINGS,
    );
  });

  it("reads the defaults when improve is not an object", () => {
    expect(parseImproveSettings(JSON.stringify({ improve: "on" }))).toEqual(
      DEFAULT_IMPROVE_SETTINGS,
    );
  });

  it("reads a valid causeParent", () => {
    const text = JSON.stringify({ improve: { causeParent: "P5-N101" } });
    expect(parseImproveSettings(text)).toEqual({
      causeParent: "P5-N101",
      reviewParent: null,
      reviewIntervalDays: DEFAULT_REVIEW_INTERVAL_DAYS,
      orchestratorProject: null,
      minimumPerCell: DEFAULT_MINIMUM_PER_CELL,
    });
  });

  it("reads a valid reviewParent (P5-N101, child 6)", () => {
    const text = JSON.stringify({ improve: { reviewParent: "P5-N101" } });
    expect(parseImproveSettings(text)).toEqual({
      causeParent: null,
      reviewParent: "P5-N101",
      reviewIntervalDays: DEFAULT_REVIEW_INTERVAL_DAYS,
      orchestratorProject: null,
      minimumPerCell: DEFAULT_MINIMUM_PER_CELL,
    });
  });

  it("falls back to null when reviewParent is not a node identifier", () => {
    expect(
      parseImproveSettings(
        JSON.stringify({ improve: { reviewParent: "not-a-node" } }),
      ),
    ).toEqual(DEFAULT_IMPROVE_SETTINGS);
    expect(
      parseImproveSettings(JSON.stringify({ improve: { reviewParent: 5 } })),
    ).toEqual(DEFAULT_IMPROVE_SETTINGS);
  });

  it("reads a valid reviewIntervalDays", () => {
    const text = JSON.stringify({ improve: { reviewIntervalDays: 14 } });
    expect(parseImproveSettings(text)).toEqual({
      causeParent: null,
      reviewParent: null,
      reviewIntervalDays: 14,
      orchestratorProject: null,
      minimumPerCell: DEFAULT_MINIMUM_PER_CELL,
    });
  });

  it("falls back to the 7-day default when reviewIntervalDays is not a positive number", () => {
    for (const bad of [0, -3, "7", null]) {
      expect(
        parseImproveSettings(
          JSON.stringify({ improve: { reviewIntervalDays: bad } }),
        ),
      ).toEqual(DEFAULT_IMPROVE_SETTINGS);
    }
  });

  it("reads a valid minimumPerCell (P5-N121, child 2, criterion 10)", () => {
    const text = JSON.stringify({ improve: { minimumPerCell: 5 } });
    expect(parseImproveSettings(text)).toEqual({
      causeParent: null,
      reviewParent: null,
      reviewIntervalDays: DEFAULT_REVIEW_INTERVAL_DAYS,
      orchestratorProject: null,
      minimumPerCell: 5,
    });
  });

  it("falls back to the 3-node default when minimumPerCell is not a positive number", () => {
    for (const bad of [0, -3, "3", null]) {
      expect(
        parseImproveSettings(
          JSON.stringify({ improve: { minimumPerCell: bad } }),
        ),
      ).toEqual(DEFAULT_IMPROVE_SETTINGS);
    }
  });

  it("falls back to null when causeParent is not a node identifier", () => {
    expect(
      parseImproveSettings(
        JSON.stringify({ improve: { causeParent: "not-a-node" } }),
      ),
    ).toEqual(DEFAULT_IMPROVE_SETTINGS);
    expect(
      parseImproveSettings(JSON.stringify({ improve: { causeParent: 5 } })),
    ).toEqual(DEFAULT_IMPROVE_SETTINGS);
  });

  it("reads a valid orchestratorProject (P5-N101, child 10, criterion 16)", () => {
    const text = JSON.stringify({
      improve: { orchestratorProject: "majodali/project-orchestrator" },
    });
    expect(parseImproveSettings(text)).toEqual({
      causeParent: null,
      reviewParent: null,
      reviewIntervalDays: DEFAULT_REVIEW_INTERVAL_DAYS,
      orchestratorProject: "majodali/project-orchestrator",
      minimumPerCell: DEFAULT_MINIMUM_PER_CELL,
    });
  });

  it("falls back to null when orchestratorProject is not owner/repo", () => {
    expect(
      parseImproveSettings(
        JSON.stringify({ improve: { orchestratorProject: "not-a-project" } }),
      ),
    ).toEqual(DEFAULT_IMPROVE_SETTINGS);
    expect(
      parseImproveSettings(
        JSON.stringify({ improve: { orchestratorProject: 5 } }),
      ),
    ).toEqual(DEFAULT_IMPROVE_SETTINGS);
  });
});
