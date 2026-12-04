import { describe, expect, it, vi } from "vitest";

import {
  CHECK_TIME_MARGIN_MS,
  raceWithTimeout,
  remainingBudgetMs,
} from "../src/model/checkBudget.js";

/**
 * The post-commit checks' own time budget (P2-N171, criterion 1):
 * `remainingBudgetMs` turns the caller's remaining time into what the
 * checks may spend, and `raceWithTimeout` is the one place a check's
 * own promise is raced against it.
 */

describe("remainingBudgetMs", () => {
  it("answers Infinity with no deadline (every existing test, every local run)", () => {
    expect(remainingBudgetMs(() => Number.POSITIVE_INFINITY, 5000)).toBe(
      Number.POSITIVE_INFINITY,
    );
  });

  it("subtracts the margin from the caller's own remaining time", () => {
    expect(remainingBudgetMs(() => 20000, 5000)).toBe(15000);
  });

  it("floors at zero rather than answering negative", () => {
    expect(remainingBudgetMs(() => 2000, 5000)).toBe(0);
    expect(remainingBudgetMs(() => 0, 5000)).toBe(0);
  });

  it("CHECK_TIME_MARGIN_MS is a positive number of milliseconds", () => {
    expect(CHECK_TIME_MARGIN_MS).toBeGreaterThan(0);
  });
});

describe("raceWithTimeout", () => {
  it("answers fn's own result when it finishes before the budget", async () => {
    const result = await raceWithTimeout(async () => true, 1000);
    expect(result).toBe(true);
  });

  it("answers false once the budget runs out, without waiting for fn", async () => {
    vi.useFakeTimers();
    try {
      let resolveFn: ((value: boolean) => void) | undefined;
      const fn = () =>
        new Promise<boolean>((resolve) => {
          resolveFn = resolve;
        });
      const racePromise = raceWithTimeout(fn, 1000);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await racePromise).toBe(false);
      // fn is still running in the background: resolving it late never
      // throws or otherwise surfaces (nothing is still listening for
      // it in a way that would fail the test).
      resolveFn!(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("treats a rejection the same as running out of time: false, not thrown", async () => {
    const result = await raceWithTimeout(
      () => Promise.reject(new Error("boom")),
      1000,
    );
    expect(result).toBe(false);
  });
});
