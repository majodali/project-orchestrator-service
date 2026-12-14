import { describe, expect, it } from "vitest";

import { inflateZipEntry, readZipEntry } from "../src/toolRun/zip.js";
import { buildEmptyZip, buildZip } from "./support/zip.js";

/**
 * src/toolRun/zip.ts (docs/specs/p5-n128-test-result-on-a-criterion.md,
 * criterion 13): the ZIP reader one entry's bytes come from, no
 * library — `node:zlib`'s `inflateRawSync` for method 8 alone. The
 * higher-level reasons `readToolReport` turns these into are
 * test/toolReport.test.ts's own.
 */

describe("readZipEntry", () => {
  it("reads a stored entry (method 0)", () => {
    const zip = buildZip("report.json", Buffer.from('{"a":1}'), 0);
    const entry = readZipEntry(zip, "report.json");
    expect(entry.kind).toBe("ok");
    if (entry.kind !== "ok") throw new Error("unreachable");
    expect(entry.method).toBe(0);
    expect(Buffer.from(entry.data).toString("utf8")).toBe('{"a":1}');
    expect(entry.uncompressedSize).toBe(7);
  });

  it("reads a deflated entry (method 8)", () => {
    const content = Buffer.from("x".repeat(500));
    const zip = buildZip("report.json", content, 8);
    const entry = readZipEntry(zip, "report.json");
    expect(entry.kind).toBe("ok");
    if (entry.kind !== "ok") throw new Error("unreachable");
    expect(entry.method).toBe(8);
    expect(entry.uncompressedSize).toBe(500);
    const inflated = inflateZipEntry(entry, 1024);
    expect(inflated.kind).toBe("ok");
    if (inflated.kind !== "ok") throw new Error("unreachable");
    expect(Buffer.from(inflated.data).toString("utf8")).toBe(
      content.toString(),
    );
  });

  it("answers not-found for a zip with no such entry", () => {
    const zip = buildZip("other.json", Buffer.from("{}"), 0);
    expect(readZipEntry(zip, "report.json")).toEqual({ kind: "not-found" });
    expect(readZipEntry(buildEmptyZip(), "report.json")).toEqual({
      kind: "not-found",
    });
  });

  it("answers unparseable for a truncated zip", () => {
    const zip = buildZip("report.json", Buffer.from('{"a":1}'), 0);
    const truncated = zip.slice(0, zip.length - 10);
    const entry = readZipEntry(truncated, "report.json");
    expect(entry.kind).toBe("unparseable");
  });

  it("answers unparseable for bytes with no end-of-central-directory record at all", () => {
    const entry = readZipEntry(new Uint8Array([1, 2, 3]), "report.json");
    expect(entry).toEqual({
      kind: "unparseable",
      reason: "no end-of-central-directory record was found",
    });
  });
});

describe("inflateZipEntry", () => {
  it("refuses an unsupported compression method", () => {
    const zip = buildZip("report.json", Buffer.from("{}"), 0);
    const entry = readZipEntry(zip, "report.json");
    if (entry.kind !== "ok") throw new Error("unreachable");
    const withMethod9 = { ...entry, method: 9 };
    expect(inflateZipEntry(withMethod9, 1024)).toEqual({
      kind: "unsupported-method",
    });
  });

  it("refuses an entry over the inflated bound, from the declared size alone", () => {
    const content = Buffer.from("x".repeat(2000));
    const zip = buildZip("report.json", content, 8);
    const entry = readZipEntry(zip, "report.json");
    if (entry.kind !== "ok") throw new Error("unreachable");
    expect(inflateZipEntry(entry, 1000)).toEqual({ kind: "over-bound" });
  });

  it("refuses a stored entry over the inflated bound too", () => {
    const content = Buffer.from("x".repeat(2000));
    const zip = buildZip("report.json", content, 0);
    const entry = readZipEntry(zip, "report.json");
    if (entry.kind !== "ok") throw new Error("unreachable");
    expect(inflateZipEntry(entry, 1000)).toEqual({ kind: "over-bound" });
  });

  it("answers an inflate error for corrupt deflate bytes", () => {
    const zip = buildZip("report.json", Buffer.from("hello"), 8);
    const entry = readZipEntry(zip, "report.json");
    if (entry.kind !== "ok") throw new Error("unreachable");
    const corrupt = { ...entry, data: new Uint8Array([255, 255, 255, 255]) };
    const result = inflateZipEntry(corrupt, 1024);
    expect(result.kind).toBe("error");
  });
});
