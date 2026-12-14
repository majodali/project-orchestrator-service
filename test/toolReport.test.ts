import { describe, expect, it } from "vitest";

import { ToolRunError } from "../src/planRegister/toolRunClient.js";
import {
  readToolReport,
  runIdFromUrl,
  TOOL_REPORT_ARTIFACT_NAME,
  TOOL_REPORT_ARTIFACT_MAX_BYTES,
  TOOL_REPORT_INFLATED_MAX_BYTES,
  type ToolReportArtifact,
  type ToolReportReader,
} from "../src/toolRun/report.js";
import { buildZip } from "./support/zip.js";

/**
 * src/toolRun/report.ts (docs/specs/p5-n128-test-result-on-a-criterion.md,
 * "The report", "The bounds", criteria 3 to 5, 11): the eight readings
 * named there, each answered `unread` with a reason, never thrown
 * (RU-013); the ninth — no recorded URL, or one not this repository's
 * — is `runIdFromUrl`'s own, read before this module is reached at
 * all.
 */

const OWNER = "majodali";
const REPO = "project-orchestrator-service";
const RUN_ID = 42;
const IDENTIFIER = "P1-N002:atVerify:verify.yml@abcdef123456";

class FakeReader implements ToolReportReader {
  artifacts: ToolReportArtifact[] = [];
  zips = new Map<number, Uint8Array>();
  listError: Error | string | undefined;
  downloadError: Error | string | undefined;

  async listArtifacts(): Promise<ToolReportArtifact[]> {
    if (this.listError !== undefined) {
      throw this.listError instanceof Error
        ? this.listError
        : new Error(this.listError);
    }
    return this.artifacts;
  }

  async downloadArtifactZip(input: {
    artifactId: number;
  }): Promise<Uint8Array> {
    if (this.downloadError !== undefined) {
      throw this.downloadError instanceof Error
        ? this.downloadError
        : new Error(this.downloadError);
    }
    const zip = this.zips.get(input.artifactId);
    if (zip === undefined) throw new Error("no such artifact");
    return zip;
  }
}

function validReport(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    toolRun: IDENTIFIER,
    ranAt: "2026-12-10T10:00:00Z",
    tests: [{ name: "it works", result: "passed" }],
    ...overrides,
  };
}

function reportZip(report: unknown, method: 0 | 8 = 0): Uint8Array {
  return buildZip("report.json", Buffer.from(JSON.stringify(report)), method);
}

describe("readToolReport: the eight readings", () => {
  it("reads a well-formed stored report", async () => {
    const reader = new FakeReader();
    reader.artifacts = [
      {
        id: 1,
        name: TOOL_REPORT_ARTIFACT_NAME,
        sizeInBytes: 10,
        expired: false,
      },
    ];
    reader.zips.set(1, reportZip(validReport()));
    const result = await readToolReport(reader, {
      owner: OWNER,
      repo: REPO,
      runId: RUN_ID,
      identifier: IDENTIFIER,
    });
    expect(result.kind).toBe("read");
    if (result.kind !== "read") throw new Error("unreachable");
    expect(result.report.tests).toEqual([
      { name: "it works", result: "passed" },
    ]);
  });

  it("reads a well-formed deflated report", async () => {
    const reader = new FakeReader();
    reader.artifacts = [
      {
        id: 1,
        name: TOOL_REPORT_ARTIFACT_NAME,
        sizeInBytes: 10,
        expired: false,
      },
    ];
    reader.zips.set(1, reportZip(validReport(), 8));
    const result = await readToolReport(reader, {
      owner: OWNER,
      repo: REPO,
      runId: RUN_ID,
      identifier: IDENTIFIER,
    });
    expect(result.kind).toBe("read");
  });

  it("1: refuses an artifact over the size bound, without downloading it", async () => {
    const reader = new FakeReader();
    reader.artifacts = [
      {
        id: 1,
        name: TOOL_REPORT_ARTIFACT_NAME,
        sizeInBytes: TOOL_REPORT_ARTIFACT_MAX_BYTES + 1,
        expired: false,
      },
    ];
    const result = await readToolReport(reader, {
      owner: OWNER,
      repo: REPO,
      runId: RUN_ID,
      identifier: IDENTIFIER,
    });
    expect(result.kind).toBe("unread");
    if (result.kind !== "unread") throw new Error("unreachable");
    expect(result.reason).toContain(String(TOOL_REPORT_ARTIFACT_MAX_BYTES));
    expect(reader.zips.has(1)).toBe(false);
  });

  it("2: refuses a report over the inflated bound, from the zip's own declared size", async () => {
    const reader = new FakeReader();
    reader.artifacts = [
      {
        id: 1,
        name: TOOL_REPORT_ARTIFACT_NAME,
        sizeInBytes: 10,
        expired: false,
      },
    ];
    const zip = reportZip(validReport(), 0);
    // The zip's own central-directory entry declares the size that
    // matters here: forging it to claim more than the bound, with no
    // actual multi-megabyte payload, is the same check a real zip bomb
    // (small compressed bytes, a huge declared size) would meet.
    reader.zips.set(
      1,
      patchCentralUncompressedSize(zip, TOOL_REPORT_INFLATED_MAX_BYTES + 1),
    );
    const result = await readToolReport(reader, {
      owner: OWNER,
      repo: REPO,
      runId: RUN_ID,
      identifier: IDENTIFIER,
    });
    expect(result.kind).toBe("unread");
    if (result.kind !== "unread") throw new Error("unreachable");
    expect(result.reason).toContain(String(TOOL_REPORT_INFLATED_MAX_BYTES));
  });

  it("3: refuses a zip with no report.json entry", async () => {
    const reader = new FakeReader();
    reader.artifacts = [
      {
        id: 1,
        name: TOOL_REPORT_ARTIFACT_NAME,
        sizeInBytes: 10,
        expired: false,
      },
    ];
    reader.zips.set(1, buildZip("other.json", Buffer.from("{}"), 0));
    const result = await readToolReport(reader, {
      owner: OWNER,
      repo: REPO,
      runId: RUN_ID,
      identifier: IDENTIFIER,
    });
    expect(result.kind).toBe("unread");
    if (result.kind !== "unread") throw new Error("unreachable");
    expect(result.reason).toContain("report.json");
  });

  it("3: refuses a zip that will not parse", async () => {
    const reader = new FakeReader();
    reader.artifacts = [
      {
        id: 1,
        name: TOOL_REPORT_ARTIFACT_NAME,
        sizeInBytes: 10,
        expired: false,
      },
    ];
    reader.zips.set(1, new Uint8Array([1, 2, 3, 4]));
    const result = await readToolReport(reader, {
      owner: OWNER,
      repo: REPO,
      runId: RUN_ID,
      identifier: IDENTIFIER,
    });
    expect(result.kind).toBe("unread");
    if (result.kind !== "unread") throw new Error("unreachable");
    expect(result.reason).toContain("parse");
  });

  it("4: refuses a compression method that is neither 0 nor 8", async () => {
    const reader = new FakeReader();
    reader.artifacts = [
      {
        id: 1,
        name: TOOL_REPORT_ARTIFACT_NAME,
        sizeInBytes: 10,
        expired: false,
      },
    ];
    const zip = buildZip(
      "report.json",
      Buffer.from(JSON.stringify(validReport())),
      0,
    );
    reader.zips.set(1, patchCentralMethod(zip, 9));
    const result = await readToolReport(reader, {
      owner: OWNER,
      repo: REPO,
      runId: RUN_ID,
      identifier: IDENTIFIER,
    });
    expect(result.kind).toBe("unread");
    if (result.kind !== "unread") throw new Error("unreachable");
    expect(result.reason).toContain("method");
  });

  it("5: refuses a body that fails the schema, naming the issue", async () => {
    const reader = new FakeReader();
    reader.artifacts = [
      {
        id: 1,
        name: TOOL_REPORT_ARTIFACT_NAME,
        sizeInBytes: 10,
        expired: false,
      },
    ];
    reader.zips.set(
      1,
      reportZip({ toolRun: IDENTIFIER, ranAt: "not-a-date", tests: [] }),
    );
    const result = await readToolReport(reader, {
      owner: OWNER,
      repo: REPO,
      runId: RUN_ID,
      identifier: IDENTIFIER,
    });
    expect(result.kind).toBe("unread");
    if (result.kind !== "unread") throw new Error("unreachable");
    expect(result.reason).toContain("schema");
  });

  it("6: rejects a report whose toolRun is not this run's, never reading it", async () => {
    const reader = new FakeReader();
    reader.artifacts = [
      {
        id: 1,
        name: TOOL_REPORT_ARTIFACT_NAME,
        sizeInBytes: 10,
        expired: false,
      },
    ];
    reader.zips.set(1, reportZip(validReport({ toolRun: "someone-else" })));
    const result = await readToolReport(reader, {
      owner: OWNER,
      repo: REPO,
      runId: RUN_ID,
      identifier: IDENTIFIER,
    });
    expect(result.kind).toBe("unread");
    if (result.kind !== "unread") throw new Error("unreachable");
    expect(result.reason).toContain(IDENTIFIER);
  });

  it("7: a missing artifact", async () => {
    const reader = new FakeReader();
    const result = await readToolReport(reader, {
      owner: OWNER,
      repo: REPO,
      runId: RUN_ID,
      identifier: IDENTIFIER,
    });
    expect(result.kind).toBe("unread");
    if (result.kind !== "unread") throw new Error("unreachable");
    expect(result.reason).toContain("none");
  });

  it("7: an expired artifact", async () => {
    const reader = new FakeReader();
    reader.artifacts = [
      {
        id: 1,
        name: TOOL_REPORT_ARTIFACT_NAME,
        sizeInBytes: 10,
        expired: true,
      },
    ];
    const result = await readToolReport(reader, {
      owner: OWNER,
      repo: REPO,
      runId: RUN_ID,
      identifier: IDENTIFIER,
    });
    expect(result.kind).toBe("unread");
    if (result.kind !== "unread") throw new Error("unreachable");
    expect(result.reason).toContain("expired");
  });

  it("8: a refused GitHub call listing artifacts, by status", async () => {
    const reader = new FakeReader();
    reader.listError = "500 server error";
    const result = await readToolReport(reader, {
      owner: OWNER,
      repo: REPO,
      runId: RUN_ID,
      identifier: IDENTIFIER,
    });
    expect(result.kind).toBe("unread");
    if (result.kind !== "unread") throw new Error("unreachable");
    expect(result.reason).toContain("500 server error");
  });

  it("8: a refused GitHub call downloading the artifact", async () => {
    const reader = new FakeReader();
    reader.artifacts = [
      {
        id: 1,
        name: TOOL_REPORT_ARTIFACT_NAME,
        sizeInBytes: 10,
        expired: false,
      },
    ];
    reader.downloadError = "403 forbidden";
    const result = await readToolReport(reader, {
      owner: OWNER,
      repo: REPO,
      runId: RUN_ID,
      identifier: IDENTIFIER,
    });
    expect(result.kind).toBe("unread");
    if (result.kind !== "unread") throw new Error("unreachable");
    expect(result.reason).toContain("403 forbidden");
  });

  it("8: a ToolRunError's reason names its status, so a 500 and a 403 do not read alike", async () => {
    const serverErrorReader = new FakeReader();
    serverErrorReader.listError = new ToolRunError(
      "could not list run 42's artifacts on majodali/project-orchestrator-service",
      500,
      "internal server error",
    );
    const serverErrorResult = await readToolReport(serverErrorReader, {
      owner: OWNER,
      repo: REPO,
      runId: RUN_ID,
      identifier: IDENTIFIER,
    });
    expect(serverErrorResult.kind).toBe("unread");
    if (serverErrorResult.kind !== "unread") throw new Error("unreachable");
    expect(serverErrorResult.reason).toContain("HTTP 500");

    const forbiddenReader = new FakeReader();
    forbiddenReader.listError = new ToolRunError(
      "could not list run 42's artifacts on majodali/project-orchestrator-service; the GitHub App needs `Actions: Read and write`, to be installed on that repository, and the workflow must be on the dispatched ref and declare `workflow_dispatch`",
      403,
      "forbidden",
    );
    const forbiddenResult = await readToolReport(forbiddenReader, {
      owner: OWNER,
      repo: REPO,
      runId: RUN_ID,
      identifier: IDENTIFIER,
    });
    expect(forbiddenResult.kind).toBe("unread");
    if (forbiddenResult.kind !== "unread") throw new Error("unreachable");
    expect(forbiddenResult.reason).toContain("HTTP 403");

    expect(serverErrorResult.reason).not.toBe(forbiddenResult.reason);
  });

  it("8: a ToolRunError refusing the artifact download names its status", async () => {
    const reader = new FakeReader();
    reader.artifacts = [
      {
        id: 1,
        name: TOOL_REPORT_ARTIFACT_NAME,
        sizeInBytes: 10,
        expired: false,
      },
    ];
    reader.downloadError = new ToolRunError(
      "could not download artifact 1 on majodali/project-orchestrator-service",
      502,
      "bad gateway",
    );
    const result = await readToolReport(reader, {
      owner: OWNER,
      repo: REPO,
      runId: RUN_ID,
      identifier: IDENTIFIER,
    });
    expect(result.kind).toBe("unread");
    if (result.kind !== "unread") throw new Error("unreachable");
    expect(result.reason).toContain("HTTP 502");
    expect(result.reason).toContain("bad gateway");
  });
});

describe("runIdFromUrl: the ninth reading", () => {
  it("reads the run id from this repository's own run URL", () => {
    expect(
      runIdFromUrl(
        `https://github.com/${OWNER}/${REPO}/actions/runs/123`,
        OWNER,
        REPO,
      ),
    ).toBe(123);
  });

  it("answers null for a null URL (no recorded URL)", () => {
    expect(runIdFromUrl(null, OWNER, REPO)).toBeNull();
  });

  it("answers null for another repository's run URL", () => {
    expect(
      runIdFromUrl(
        "https://github.com/majodali/project-orchestrator/actions/runs/123",
        OWNER,
        REPO,
      ),
    ).toBeNull();
  });

  it("answers null for a URL that is not a run URL at all", () => {
    expect(runIdFromUrl("https://example.com/", OWNER, REPO)).toBeNull();
  });
});

/** Patches the central directory entry's `method` field of a
 * single-entry zip built by `buildZip`: `readZipEntry` reads `method`
 * from there, not the local file header, so this is what the reader
 * under test actually sees. */
function patchCentralMethod(zip: Uint8Array, method: number): Uint8Array {
  const out = new Uint8Array(zip);
  const eocdOffset = out.length - 22;
  const centralDirOffset =
    out[eocdOffset + 16]! |
    (out[eocdOffset + 17]! << 8) |
    (out[eocdOffset + 18]! << 16) |
    (out[eocdOffset + 19]! << 24);
  out[centralDirOffset + 10] = method & 0xff;
  out[centralDirOffset + 11] = (method >> 8) & 0xff;
  return out;
}

/** Patches the central directory entry's declared `uncompressedSize`
 * field (`readZipEntry`'s own) of a single-entry zip built by
 * `buildZip`. */
function patchCentralUncompressedSize(
  zip: Uint8Array,
  size: number,
): Uint8Array {
  const out = new Uint8Array(zip);
  const eocdOffset = out.length - 22;
  const centralDirOffset =
    out[eocdOffset + 16]! |
    (out[eocdOffset + 17]! << 8) |
    (out[eocdOffset + 18]! << 16) |
    (out[eocdOffset + 19]! << 24);
  out[centralDirOffset + 24] = size & 0xff;
  out[centralDirOffset + 25] = (size >> 8) & 0xff;
  out[centralDirOffset + 26] = (size >> 16) & 0xff;
  out[centralDirOffset + 27] = (size >> 24) & 0xff;
  return out;
}
