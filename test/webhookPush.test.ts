import { describe, expect, it } from "vitest";

import {
  isDefaultBranchPush,
  pushIsServiceMade,
  touchedOwnedPaths,
} from "../src/webhook/push.js";
import type { PushPayload } from "../src/webhook/push.js";

/**
 * Reading a `push` webhook payload (node P2-N025, C5): the default
 * branch check, which commits touch an owned path
 * (`src/model/store.ts`'s `isWritablePath`), and whether the push was
 * the service's own.
 */

function payload(overrides: Partial<PushPayload> = {}): PushPayload {
  return {
    ref: "refs/heads/main",
    after: "a".repeat(40),
    repository: {
      name: "project-orchestrator-service",
      owner: { login: "majodali" },
      default_branch: "main",
    },
    sender: { type: "User" },
    commits: [],
    ...overrides,
  };
}

describe("isDefaultBranchPush", () => {
  it("is true for a push to the repository's own default branch", () => {
    expect(isDefaultBranchPush(payload())).toBe(true);
  });

  it("is false for a push to another branch", () => {
    expect(isDefaultBranchPush(payload({ ref: "refs/heads/feature" }))).toBe(
      false,
    );
  });

  it("is false for a tag push", () => {
    expect(isDefaultBranchPush(payload({ ref: "refs/tags/v1" }))).toBe(false);
  });
});

describe("touchedOwnedPaths", () => {
  it("names an owned path touched by any commit, each once", () => {
    const touched = touchedOwnedPaths(
      payload({
        commits: [
          { modified: ["orchestration/state.json", "README.md"] },
          { added: ["orchestration/journal/2026-12.jsonl"] },
          { modified: ["orchestration/state.json"] },
        ],
      }),
    );
    expect(touched.sort()).toEqual([
      "orchestration/journal/2026-12.jsonl",
      "orchestration/state.json",
    ]);
  });

  it("is empty when no commit touches an owned path", () => {
    expect(
      touchedOwnedPaths(payload({ commits: [{ modified: ["README.md"] }] })),
    ).toEqual([]);
  });

  it("is empty for a push with no commits", () => {
    expect(touchedOwnedPaths(payload({ commits: undefined }))).toEqual([]);
  });

  it("never names the frozen journal, which is readable but not writable", () => {
    expect(
      touchedOwnedPaths(
        payload({ commits: [{ modified: ["orchestration/journal.jsonl"] }] }),
      ),
    ).toEqual([]);
  });
});

describe("pushIsServiceMade (criterion 18e: proven over both payloads)", () => {
  it("is true when the sender is the App's bot, whatever the SHA", () => {
    expect(pushIsServiceMade(payload({ sender: { type: "Bot" } }), null)).toBe(
      true,
    );
    expect(
      pushIsServiceMade(payload({ sender: { type: "Bot" } }), "b".repeat(40)),
    ).toBe(true);
  });

  it("is true when the pushed head is the last SHA the service wrote, even for a non-bot sender", () => {
    const sha = "a".repeat(40);
    expect(
      pushIsServiceMade(payload({ after: sha, sender: { type: "User" } }), sha),
    ).toBe(true);
  });

  it("is false for a non-bot sender whose head does not match the last known SHA", () => {
    expect(
      pushIsServiceMade(
        payload({ after: "a".repeat(40), sender: { type: "User" } }),
        "b".repeat(40),
      ),
    ).toBe(false);
  });

  it("is false when nothing is known yet (no marker) and the sender is not the bot", () => {
    expect(pushIsServiceMade(payload({ sender: { type: "User" } }), null)).toBe(
      false,
    );
  });
});
