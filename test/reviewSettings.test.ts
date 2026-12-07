import { describe, expect, it } from "vitest";

import {
  DEFAULT_REVIEW_SETTINGS,
  parseReviewSettings,
} from "../src/review/settings.js";

/**
 * The `review` section of `orchestration/orchestrator.json` (P6-N009,
 * child A1, criterion 1): absent, malformed or wrongly typed all read
 * as the defaults, the same way `src/measure/settings.ts`,
 * `src/watch/settings.ts` and `src/fire/settings.ts` read their own
 * sections. Never throws.
 */

describe("parseReviewSettings", () => {
  it("reads the defaults when the file does not exist", () => {
    expect(parseReviewSettings(null)).toEqual(DEFAULT_REVIEW_SETTINGS);
  });

  it("reads the defaults when the text is not JSON", () => {
    expect(parseReviewSettings("not json")).toEqual(DEFAULT_REVIEW_SETTINGS);
  });

  it("reads the defaults when the file carries no review section", () => {
    expect(parseReviewSettings(JSON.stringify({ fire: {} }))).toEqual(
      DEFAULT_REVIEW_SETTINGS,
    );
  });

  it("reads the defaults when review is not an object", () => {
    expect(parseReviewSettings(JSON.stringify({ review: "on" }))).toEqual(
      DEFAULT_REVIEW_SETTINGS,
    );
  });

  it("reads a full, valid section", () => {
    const text = JSON.stringify({
      review: {
        withholdWorkerAccount: true,
        diffBytes: 1000,
        documentBytes: 500,
      },
    });
    expect(parseReviewSettings(text)).toEqual({
      withholdWorkerAccount: true,
      diffBytes: 1000,
      documentBytes: 500,
    });
  });

  it("falls back to each default field independently when one is wrongly typed", () => {
    const text = JSON.stringify({
      review: {
        withholdWorkerAccount: "yes",
        diffBytes: -5,
        documentBytes: "a lot",
      },
    });
    expect(parseReviewSettings(text)).toEqual(DEFAULT_REVIEW_SETTINGS);
  });
});
