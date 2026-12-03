import { describe, expect, it } from "vitest";

import {
  DEFAULT_FINDING_KINDS,
  DEFAULT_MEASURE_SETTINGS,
  parseMeasureSettings,
} from "../src/model/measureSettings.js";

/** The measure settings (P6-N011, "The setting"): absent, malformed
 * or wrongly typed reads as the defaults, never throwing; D452's six
 * finding kinds, focus off as shipped (D336's precedent, F2's cost),
 * and a week for the attention form's own bound. */
describe("parseMeasureSettings", () => {
  it("is the defaults when the file does not exist yet", () => {
    expect(parseMeasureSettings(null)).toEqual(DEFAULT_MEASURE_SETTINGS);
  });

  it("is the defaults when the JSON is malformed", () => {
    expect(parseMeasureSettings("not json")).toEqual(DEFAULT_MEASURE_SETTINGS);
  });

  it("is the defaults when there is no measure section", () => {
    expect(
      parseMeasureSettings(JSON.stringify({ fire: { enabled: true } })),
    ).toEqual(DEFAULT_MEASURE_SETTINGS);
  });

  it("D452: the default finding kinds are the six, other left out", () => {
    expect(DEFAULT_FINDING_KINDS).toEqual([
      "criterion-unmet",
      "defect",
      "test-gap",
      "process",
      "documentation",
      "cost",
    ]);
  });

  it("focus ships off, even when the section is given but incomplete", () => {
    expect(
      parseMeasureSettings(JSON.stringify({ measure: {} })).focus.enabled,
    ).toBe(false);
  });

  it("reads every field when the section gives all of them", () => {
    const settings = parseMeasureSettings(
      JSON.stringify({
        measure: {
          findingKinds: ["defect", "other"],
          focus: { enabled: true, bucketMinutes: 20, perDayCap: 60 },
          attention: { maxMinutes: 500 },
        },
      }),
    );
    expect(settings).toEqual({
      findingKinds: ["defect", "other"],
      focus: { enabled: true, bucketMinutes: 20, perDayCap: 60 },
      attention: { maxMinutes: 500 },
    });
  });

  it("falls back on each field independently when it is malformed", () => {
    const settings = parseMeasureSettings(
      JSON.stringify({
        measure: {
          findingKinds: "not an array",
          focus: { enabled: true, bucketMinutes: -5, perDayCap: 0 },
          attention: { maxMinutes: "a lot" },
        },
      }),
    );
    expect(settings.findingKinds).toEqual(DEFAULT_FINDING_KINDS);
    expect(settings.focus.enabled).toBe(true);
    expect(settings.focus.bucketMinutes).toBe(
      DEFAULT_MEASURE_SETTINGS.focus.bucketMinutes,
    );
    expect(settings.focus.perDayCap).toBe(
      DEFAULT_MEASURE_SETTINGS.focus.perDayCap,
    );
    expect(settings.attention.maxMinutes).toBe(
      DEFAULT_MEASURE_SETTINGS.attention.maxMinutes,
    );
  });
});
