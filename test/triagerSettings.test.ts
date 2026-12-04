import { describe, expect, it } from "vitest";

import {
  DEFAULT_TRIAGER_MIN_INTERVAL_MINUTES,
  DEFAULT_TRIAGER_MODEL,
  DEFAULT_TRIAGER_PER_DAY_CAP,
  DEFAULT_TRIAGER_QUIET_MINUTES,
  DISABLED_TRIAGER_SETTINGS,
  TRIAGER_EVENTS,
  parseTriagerSettings,
} from "../src/triager/settings.js";

/** `orchestration/orchestrator.json`'s `triager` section (P5-N044,
 * specification: "The settings"; D336: the path stays off until the
 * owner's setup exists and turns it on). */
describe("parseTriagerSettings", () => {
  it("is disabled when there is no settings file", () => {
    expect(parseTriagerSettings(null)).toEqual(DISABLED_TRIAGER_SETTINGS);
  });

  it("is disabled, not thrown, on invalid JSON", () => {
    expect(parseTriagerSettings("{not json")).toEqual(
      DISABLED_TRIAGER_SETTINGS,
    );
  });

  it("is disabled when the file carries no triager section", () => {
    const settings = parseTriagerSettings(JSON.stringify({ fire: {} }));
    expect(settings).toEqual(DISABLED_TRIAGER_SETTINGS);
  });

  it("is disabled when the section does not say enabled: true", () => {
    const settings = parseTriagerSettings(
      JSON.stringify({ triager: { minIntervalMinutes: 30 } }),
    );
    expect(settings.enabled).toBe(false);
  });

  it("parses an enabled section with a scheduled task and mayClose", () => {
    const settings = parseTriagerSettings(
      JSON.stringify({
        triager: {
          enabled: true,
          minIntervalMinutes: 15,
          perDayCap: 20,
          model: "claude-haiku-5-5",
          trig: "trig_triager",
          secret: "agent/triager",
          events: ["decision-opened", "fire-report"],
          mayClose: ["fire-report-answered"],
          quietMinutes: 30,
        },
      }),
    );
    expect(settings).toEqual({
      enabled: true,
      minIntervalMinutes: 15,
      perDayCap: 20,
      model: "claude-haiku-5-5",
      events: ["decision-opened", "fire-report"],
      mayClose: ["fire-report-answered"],
      task: { trig: "trig_triager", secret: "agent/triager" },
      quietMinutes: 30,
    });
  });

  it("defaults minIntervalMinutes, perDayCap, model and quietMinutes, and every event, when absent or invalid", () => {
    const settings = parseTriagerSettings(
      JSON.stringify({
        triager: {
          enabled: true,
          minIntervalMinutes: -5,
          quietMinutes: -5,
          events: ["bogus"],
        },
      }),
    );
    expect(settings.minIntervalMinutes).toBe(
      DEFAULT_TRIAGER_MIN_INTERVAL_MINUTES,
    );
    expect(settings.perDayCap).toBe(DEFAULT_TRIAGER_PER_DAY_CAP);
    expect(settings.model).toBe(DEFAULT_TRIAGER_MODEL);
    expect(settings.quietMinutes).toBe(DEFAULT_TRIAGER_QUIET_MINUTES);
    expect(settings.events).toEqual(TRIAGER_EVENTS);
    expect(settings.mayClose).toEqual([]);
  });

  it("leaves task null when trig or secret is missing", () => {
    const settings = parseTriagerSettings(
      JSON.stringify({ triager: { enabled: true, trig: "trig_only" } }),
    );
    expect(settings.task).toBeNull();
  });

  it("includes task-quiet among the default events (P2-N211)", () => {
    expect(TRIAGER_EVENTS).toContain("task-quiet");
    expect(DISABLED_TRIAGER_SETTINGS.events).toContain("task-quiet");
  });
});
