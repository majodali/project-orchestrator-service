import { describe, expect, it } from "vitest";

import { cutAtBytes, cutDocument, cutPatch } from "../src/review/cut.js";

/**
 * The one byte cut `patch` and `criteria` both apply (P6-N009, child
 * A1, criteria 4 and 5): never splitting a UTF-8 character, one line
 * naming what was dropped.
 */

describe("cutAtBytes", () => {
  it("answers null when the text already fits", () => {
    expect(cutAtBytes("short", 100)).toBeNull();
  });

  it("cuts to the byte cap, never inside a multi-byte character", () => {
    // "é" is two UTF-8 bytes; a cut at 1 byte must back off to 0.
    const result = cutAtBytes("aé", 2);
    expect(result).not.toBeNull();
    expect(Buffer.byteLength(result!.text, "utf8")).toBeLessThanOrEqual(2);
    // The kept text parses back to valid UTF-8 (no replacement char).
    expect(result!.text).toBe("a");
    expect(result!.droppedBytes).toBe(2);
  });
});

describe("cutDocument", () => {
  it("answers the text unchanged, with no cut marker, when it fits", () => {
    expect(cutDocument("short text", 1000)).toEqual({
      text: "short text",
      cut: null,
    });
  });

  it("cuts at the cap and names the characters dropped in one line", () => {
    const text = "x".repeat(100);
    const { text: cutText, cut } = cutDocument(text, 10);
    expect(cutText.startsWith("x".repeat(10))).toBe(true);
    expect(cut).not.toBeNull();
    expect(cutText).toContain(cut!);
    expect(cut).toMatch(/90 more characters cut/);
  });
});

describe("cutPatch", () => {
  it("joins every file's diff in order when it all fits", () => {
    const { patch, cut } = cutPatch(
      [
        { filename: "a.ts", patch: "@@ -1 +1 @@\n-old\n+new" },
        { filename: "b.ts", patch: "@@ -1 +1 @@\n-x\n+y" },
      ],
      10_000,
    );
    expect(cut).toBeNull();
    expect(patch.indexOf("a.ts")).toBeLessThan(patch.indexOf("b.ts"));
    expect(patch).toContain("-old");
    expect(patch).toContain("+y");
  });

  it("treats a file with no patch (binary, or too large for GitHub to diff) as empty", () => {
    const { patch, cut } = cutPatch(
      [{ filename: "image.png" }, { filename: "a.ts", patch: "+x" }],
      10_000,
    );
    expect(cut).toBeNull();
    expect(patch).toContain("image.png");
    expect(patch).toContain("+x");
  });

  it("cuts at diffBytes, naming the characters and the files dropped whole", () => {
    const files = [
      { filename: "a.ts", patch: "a".repeat(50) },
      { filename: "b.ts", patch: "b".repeat(50) },
      { filename: "c.ts", patch: "c".repeat(50) },
    ];
    // Small enough that only the first file's segment fits.
    const { patch, cut } = cutPatch(files, 60);
    expect(cut).not.toBeNull();
    expect(patch).toContain("a.ts");
    expect(patch).not.toContain("c.ts");
    expect(patch).toContain(cut!);
    expect(cut).toMatch(/more files cut/);
  });

  it("does not count a file that is only partly shown as dropped", () => {
    const files = [
      { filename: "a.ts", patch: "a".repeat(200) },
      { filename: "b.ts", patch: "b".repeat(50) },
    ];
    // The cut lands inside a.ts's own segment: a.ts is partly shown,
    // not dropped; only b.ts, which never starts, is dropped.
    const { cut } = cutPatch(files, 60);
    expect(cut).toMatch(/1 more files cut/);
  });
});
