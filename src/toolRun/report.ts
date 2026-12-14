/**
 * The per-test report a tool run carries (docs/specs/
 * p5-n128-test-result-on-a-criterion.md, D726, "The report", "The
 * bounds"): one workflow artifact, named `tool-report`, holding one
 * file, `report.json`, listed and downloaded through the App's
 * `Actions: Read and write` (D152), read with `src/toolRun/zip.ts`
 * alone — no new dependency (criterion 13). Each of the eight
 * readings "The bounds" names is answered as `unread`, with the
 * reason, never thrown: the ninth, a run with no recorded URL or one
 * whose URL is not this repository's, is the caller's own, before
 * this module is reached at all (`runIdFromUrl`).
 */

import { z } from "zod";

import { ToolRunError } from "../planRegister/toolRunClient.js";
import { inflateZipEntry, readZipEntry } from "./zip.js";

export const TOOL_REPORT_ARTIFACT_NAME = "tool-report";
export const TOOL_REPORT_FILE_NAME = "report.json";

/** The listing's `size_in_bytes` bound: over this, the artifact is
 * not downloaded (The bounds, reading 1). */
export const TOOL_REPORT_ARTIFACT_MAX_BYTES = 1 * 1024 * 1024;

/** `report.json`'s own inflated-size bound: over this, it is not
 * parsed (The bounds, reading 2). */
export const TOOL_REPORT_INFLATED_MAX_BYTES = 4 * 1024 * 1024;

const REPORT_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const reportTimestamp = z
  .string()
  .regex(REPORT_TIMESTAMP, "a UTC timestamp, YYYY-MM-DDThh:mm:ssZ");

export const TOOL_REPORT_TEST_RESULTS = [
  "passed",
  "failed",
  "skipped",
] as const;
export type ToolReportResult = (typeof TOOL_REPORT_TEST_RESULTS)[number];

export const toolReportTestSchema = z.object({
  name: z.string().min(1).max(200),
  result: z.enum(TOOL_REPORT_TEST_RESULTS),
  /** Stands for this test where given; the report's own `ranAt`
   * otherwise (The report). */
  ranAt: reportTimestamp.optional(),
});
export type ToolReportTest = z.infer<typeof toolReportTestSchema>;

/** `report.json`'s own schema, validated whole (The report): `toolRun`
 * checked against the run's own identifier by the caller, never here,
 * since that check needs no schema — just string equality. */
export const toolReportSchema = z.object({
  toolRun: z.string().min(1),
  ranAt: reportTimestamp,
  tests: z.array(toolReportTestSchema).min(1).max(1000),
});
export type ToolReport = z.infer<typeof toolReportSchema>;

export interface ToolReportArtifact {
  readonly id: number;
  readonly name: string;
  readonly sizeInBytes: number;
  readonly expired: boolean;
}

export interface ToolReportReader {
  /** Every artifact of one workflow run (up to the first page of
   * 100): `GET /repos/{owner}/{repo}/actions/runs/{run_id}/artifacts`
   * (The report, "Reading the artifact"). */
  listArtifacts(input: {
    owner: string;
    repo: string;
    runId: number;
  }): Promise<ToolReportArtifact[]>;
  /** The artifact's zip, whole: `GET /repos/{owner}/{repo}/actions/
   * artifacts/{artifact_id}/zip`, whose redirect to the signed URL
   * `fetch` follows itself. */
  downloadArtifactZip(input: {
    owner: string;
    repo: string;
    artifactId: number;
  }): Promise<Uint8Array>;
}

export type ToolReportReadResult =
  | { readonly kind: "read"; readonly report: ToolReport }
  | { readonly kind: "unread"; readonly reason: string };

/** A refused call's reason names the status, as every other GitHub
 * seam's refusal does (`${err.message} (HTTP ${err.status}): ${err.body}`,
 * src/stateTools.ts and elsewhere): without it, a 500 and a 403 read
 * alike, since `ToolRunError`'s own message carries no status. */
function describe(err: unknown): string {
  if (err instanceof ToolRunError) {
    return `${err.message} (HTTP ${err.status}): ${err.body}`;
  }
  return err instanceof Error ? err.message : String(err);
}

/** Reads and validates the `tool-report` artifact of one completed
 * run, against the eight readings "The bounds" names, never throwing:
 * every failure answers `unread`, with the reason (RU-013). */
export async function readToolReport(
  reader: ToolReportReader,
  input: { owner: string; repo: string; runId: number; identifier: string },
): Promise<ToolReportReadResult> {
  let artifacts: ToolReportArtifact[];
  try {
    artifacts = await reader.listArtifacts(input);
  } catch (err) {
    return {
      kind: "unread",
      reason: `required a listing of run ${input.runId}'s artifacts on ${input.owner}/${input.repo}; the call was refused: ${describe(err)}`,
    };
  }
  const artifact = artifacts.find((a) => a.name === TOOL_REPORT_ARTIFACT_NAME);
  if (artifact === undefined || artifact.expired) {
    return {
      kind: "unread",
      reason: `required an unexpired artifact named "${TOOL_REPORT_ARTIFACT_NAME}" on run ${input.runId}; found ${artifact === undefined ? "none" : "it expired"}`,
    };
  }
  if (artifact.sizeInBytes > TOOL_REPORT_ARTIFACT_MAX_BYTES) {
    return {
      kind: "unread",
      reason: `required the "${TOOL_REPORT_ARTIFACT_NAME}" artifact at or under ${TOOL_REPORT_ARTIFACT_MAX_BYTES} bytes; found ${artifact.sizeInBytes}`,
    };
  }
  let zip: Uint8Array;
  try {
    zip = await reader.downloadArtifactZip({
      owner: input.owner,
      repo: input.repo,
      artifactId: artifact.id,
    });
  } catch (err) {
    return {
      kind: "unread",
      reason: `required a download of artifact ${artifact.id} on ${input.owner}/${input.repo}; the call was refused: ${describe(err)}`,
    };
  }
  const entry = readZipEntry(zip, TOOL_REPORT_FILE_NAME);
  if (entry.kind === "not-found") {
    return {
      kind: "unread",
      reason: `required a "${TOOL_REPORT_FILE_NAME}" entry in the "${TOOL_REPORT_ARTIFACT_NAME}" zip; found none`,
    };
  }
  if (entry.kind === "unparseable") {
    return {
      kind: "unread",
      reason: `required a parseable "${TOOL_REPORT_ARTIFACT_NAME}" zip; ${entry.reason}`,
    };
  }
  const inflated = inflateZipEntry(entry, TOOL_REPORT_INFLATED_MAX_BYTES);
  if (inflated.kind === "unsupported-method") {
    return {
      kind: "unread",
      reason: `required "${TOOL_REPORT_FILE_NAME}" stored or deflated (method 0 or 8); found method ${entry.method}`,
    };
  }
  if (inflated.kind === "over-bound") {
    return {
      kind: "unread",
      reason: `required "${TOOL_REPORT_FILE_NAME}" at or under ${TOOL_REPORT_INFLATED_MAX_BYTES} bytes inflated; found ${entry.uncompressedSize}`,
    };
  }
  if (inflated.kind === "error") {
    return {
      kind: "unread",
      reason: `required a parseable "${TOOL_REPORT_ARTIFACT_NAME}" zip; "${TOOL_REPORT_FILE_NAME}" would not inflate: ${inflated.reason}`,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(inflated.data).toString("utf8"));
  } catch (err) {
    return {
      kind: "unread",
      reason: `required "${TOOL_REPORT_FILE_NAME}" to match the report schema; found invalid JSON: ${describe(err)}`,
    };
  }
  const result = toolReportSchema.safeParse(parsed);
  if (!result.success) {
    const issue = result.error.issues[0]!;
    return {
      kind: "unread",
      reason: `required "${TOOL_REPORT_FILE_NAME}" to match the report schema at ${issue.path.join(".") || "(root)"}; found ${issue.message}`,
    };
  }
  if (result.data.toolRun !== input.identifier) {
    return {
      kind: "unread",
      reason: `required toolRun ${JSON.stringify(input.identifier)}; found ${JSON.stringify(result.data.toolRun)}`,
    };
  }
  return { kind: "read", report: result.data };
}

/** This run's numeric id, from its own `html_url`, accepted only from
 * `https://github.com/<owner>/<repo>/actions/runs/<digits>` (Three
 * corrections (1)): null when the URL is absent or names another
 * repository — the ninth reading "The bounds" names, read here rather
 * than inside `readToolReport` because without an id there is nothing
 * to call. */
export function runIdFromUrl(
  url: string | null,
  owner: string,
  repo: string,
): number | null {
  if (url === null) return null;
  const prefix = `https://github.com/${owner}/${repo}/actions/runs/`;
  if (!url.startsWith(prefix)) return null;
  const rest = url.slice(prefix.length);
  const match = /^(\d+)(?:[/?#].*)?$/.exec(rest);
  if (match === null) return null;
  return Number(match[1]);
}
