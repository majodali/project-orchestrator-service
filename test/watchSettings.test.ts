import { describe, expect, it } from "vitest";

import {
  DEFAULT_WATCH_PER_DAY_CAP,
  DISABLED_WATCH_SETTINGS,
  parseWatchSettings,
} from "../src/watch/settings.js";

/** The watch tier's settings (P5-N033, "The settings"; criterion 14):
 * ships disabled until the owner's setup exists (D336). */
describe("parseWatchSettings", () => {
  it("is disabled when the file does not exist yet", () => {
    expect(parseWatchSettings(null)).toEqual(DISABLED_WATCH_SETTINGS);
  });

  it("is disabled when the JSON is malformed", () => {
    expect(parseWatchSettings("not json")).toEqual(DISABLED_WATCH_SETTINGS);
  });

  it("is disabled when there is no watch section", () => {
    expect(
      parseWatchSettings(JSON.stringify({ fire: { enabled: true } })),
    ).toEqual(DISABLED_WATCH_SETTINGS);
  });

  it("is disabled when enabled is anything but true", () => {
    expect(
      parseWatchSettings(JSON.stringify({ watch: { enabled: "yes" } })),
    ).toEqual(DISABLED_WATCH_SETTINGS);
  });

  it("reads enabled and perDayCap when both are set", () => {
    expect(
      parseWatchSettings(
        JSON.stringify({ watch: { enabled: true, perDayCap: 10 } }),
      ),
    ).toEqual({ enabled: true, perDayCap: 10 });
  });

  it("falls back to the default perDayCap when it is missing or invalid", () => {
    expect(
      parseWatchSettings(JSON.stringify({ watch: { enabled: true } })),
    ).toEqual({ enabled: true, perDayCap: DEFAULT_WATCH_PER_DAY_CAP });
    expect(
      parseWatchSettings(
        JSON.stringify({ watch: { enabled: true, perDayCap: -1 } }),
      ),
    ).toEqual({ enabled: true, perDayCap: DEFAULT_WATCH_PER_DAY_CAP });
  });
});
