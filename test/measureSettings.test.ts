import { describe, expect, it } from "vitest";

import {
  DEFAULT_MEASURE_SETTINGS,
  parseMeasureSettings,
} from "../src/measure/settings.js";

/**
 * The `measure` section of `orchestration/orchestrator.json` (P6-N011,
 * child A, criterion 11): absent, malformed or wrongly typed all read
 * as the defaults, the same way `src/watch/settings.ts` and
 * `src/fire/settings.ts` read their own sections. Never throws.
 */

describe("parseMeasureSettings", () => {
  it("reads the defaults when the file does not exist", () => {
    expect(parseMeasureSettings(null)).toEqual(DEFAULT_MEASURE_SETTINGS);
  });

  it("reads the defaults when the text is not JSON", () => {
    expect(parseMeasureSettings("not json")).toEqual(DEFAULT_MEASURE_SETTINGS);
  });

  it("reads the defaults when the file carries no measure section", () => {
    expect(parseMeasureSettings(JSON.stringify({ fire: {} }))).toEqual(
      DEFAULT_MEASURE_SETTINGS,
    );
  });

  it("reads the defaults when measure is not an object", () => {
    expect(parseMeasureSettings(JSON.stringify({ measure: "on" }))).toEqual(
      DEFAULT_MEASURE_SETTINGS,
    );
  });

  it("reads a full, valid section", () => {
    const text = JSON.stringify({
      measure: {
        findingKinds: ["defect", "process"],
        focus: { enabled: true, bucketMinutes: 20, perDayCap: 10 },
        attention: { maxMinutes: 500 },
      },
    });
    expect(parseMeasureSettings(text)).toEqual({
      findingKinds: ["defect", "process"],
      focus: { enabled: true, bucketMinutes: 20, perDayCap: 10 },
      attention: { maxMinutes: 500 },
    });
  });

  it("falls back to each default field independently when one is wrongly typed", () => {
    const text = JSON.stringify({
      measure: {
        findingKinds: "not an array",
        focus: { enabled: "yes", bucketMinutes: -5, perDayCap: 0 },
        attention: { maxMinutes: "a lot" },
      },
    });
    expect(parseMeasureSettings(text)).toEqual({
      ...DEFAULT_MEASURE_SETTINGS,
      focus: { ...DEFAULT_MEASURE_SETTINGS.focus, enabled: false },
    });
  });
});
