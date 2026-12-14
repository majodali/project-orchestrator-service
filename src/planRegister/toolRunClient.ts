/**
 * Starts a custom tool and reads its verdict through the installed
 * App (P6-N007, child A2; docs/specs/
 * p6-n007-tool-points-in-the-service.md, Criteria of child A2): the
 * same `workflow_dispatch` call `GithubAppPreviewDispatch`
 * (./previewDispatch.ts) makes, with one input, `tool`; the run is
 * found by one listing of the dispatched ref's head, no poll, the
 * same permission, `Actions: Read and write` (D152), as the preview
 * dispatch already needs.
 */

import type {
  ToolReportArtifact,
  ToolReportReader,
} from "../toolRun/report.js";

const GITHUB_API_BASE = "https://api.github.com";
const USER_AGENT = "project-orchestrator-service";

export interface ToolDispatchResult {
  readonly refHeadSha: string;
}

export interface ToolDispatch {
  /** Dispatches `.github/workflows/<workflowFile>` on `ref`, with
   * exactly one input, `tool`, whose value is `toolInputText`
   * (criterion 1); answers `ref`'s head commit, read before the
   * dispatch (criterion 3). */
  dispatch(input: {
    owner: string;
    repo: string;
    workflowFile: string;
    ref: string;
    toolInputText: string;
  }): Promise<ToolDispatchResult>;
}

export type ToolRunReadResult =
  | { readonly state: "passed"; readonly runUrl: string | null }
  | {
      readonly state: "failed";
      readonly runUrl: string | null;
      readonly conclusion: string;
    }
  /** `found` is `true` when at least one eligible run (created at or
   * after the dispatch) exists but has not completed, `false` when
   * none does — the distinction the after-merge tool point needs
   * (P6-N007, child A4) between a run still running and one never
   * found at all; `beforeClose` and `atVerify` read only `state`. */
  | { readonly state: "pending"; readonly found: boolean };

export interface ToolRunReader {
  /** The verdict of the run matching `identifier`, or, failing that,
   * the newest run of `workflowFile` created at or after
   * `dispatchedAt` on `headSha` (criteria 5 and 6): `pending` when
   * none is found yet, or one is found but not yet completed. */
  readVerdict(input: {
    owner: string;
    repo: string;
    workflowFile: string;
    headSha: string;
    dispatchedAt: Date;
    identifier: string;
  }): Promise<ToolRunReadResult>;
}

export class ToolRunError extends Error {
  readonly status: number;
  readonly body: string;
  constructor(message: string, status: number, body: string) {
    super(message);
    this.name = "ToolRunError";
    this.status = status;
    this.body = body;
  }
}

async function safeText(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 2000);
  } catch {
    return "";
  }
}

interface WorkflowRun {
  readonly html_url?: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly created_at: string;
  readonly display_title?: string;
  readonly name?: string;
  readonly run_number?: number;
}

export class GithubAppToolRun
  implements ToolDispatch, ToolRunReader, ToolReportReader
{
  private readonly getInstallationToken: () => Promise<string>;
  private readonly fetchImpl: typeof fetch;

  constructor(
    getInstallationToken: () => Promise<string>,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.getInstallationToken = getInstallationToken;
    this.fetchImpl = fetchImpl;
  }

  private async call(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Response> {
    const token = await this.getInstallationToken();
    return this.fetchImpl(`${GITHUB_API_BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": USER_AGENT,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  private async fail(what: string, res: Response): Promise<never> {
    const hint =
      res.status === 403 || res.status === 404
        ? "; the GitHub App needs `Actions: Read and write`, to be installed on that repository, and the workflow must be on the dispatched ref and declare `workflow_dispatch`"
        : "";
    throw new ToolRunError(`${what}${hint}`, res.status, await safeText(res));
  }

  async dispatch(input: {
    owner: string;
    repo: string;
    workflowFile: string;
    ref: string;
    toolInputText: string;
  }): Promise<ToolDispatchResult> {
    const branchRes = await this.call(
      "GET",
      `/repos/${input.owner}/${input.repo}/branches/${encodeURIComponent(input.ref)}`,
    );
    if (!branchRes.ok) {
      return this.fail(
        `could not read ${input.owner}/${input.repo}@${input.ref}'s head commit`,
        branchRes,
      );
    }
    const refHeadSha = ((await branchRes.json()) as { commit: { sha: string } })
      .commit.sha;
    const dispatchRes = await this.call(
      "POST",
      `/repos/${input.owner}/${input.repo}/actions/workflows/${encodeURIComponent(input.workflowFile)}/dispatches`,
      { ref: input.ref, inputs: { tool: input.toolInputText } },
    );
    if (!dispatchRes.ok) {
      return this.fail(
        `could not dispatch ${input.workflowFile} on ${input.owner}/${input.repo}`,
        dispatchRes,
      );
    }
    return { refHeadSha };
  }

  async readVerdict(input: {
    owner: string;
    repo: string;
    workflowFile: string;
    headSha: string;
    dispatchedAt: Date;
    identifier: string;
  }): Promise<ToolRunReadResult> {
    const res = await this.call(
      "GET",
      `/repos/${input.owner}/${input.repo}/actions/workflows/${encodeURIComponent(input.workflowFile)}/runs` +
        `?head_sha=${encodeURIComponent(input.headSha)}&event=workflow_dispatch&per_page=100`,
    );
    if (!res.ok) {
      return this.fail(
        `could not read ${input.workflowFile}'s runs on ${input.owner}/${input.repo}`,
        res,
      );
    }
    const body = (await res.json()) as { workflow_runs: WorkflowRun[] };
    const dispatchedAtIso = input.dispatchedAt.toISOString();
    const eligible = body.workflow_runs.filter(
      (r) => r.created_at >= dispatchedAtIso,
    );
    const matching = eligible.find(
      (r) =>
        (r.display_title && r.display_title.includes(input.identifier)) ||
        (r.name && r.name.includes(input.identifier)),
    );
    const chosen =
      matching ??
      eligible.reduce<WorkflowRun | undefined>((newest, r) => {
        if (newest === undefined) return r;
        return r.created_at > newest.created_at ? r : newest;
      }, undefined);
    if (chosen === undefined || chosen.status !== "completed") {
      return { state: "pending", found: eligible.length > 0 };
    }
    const runUrl = chosen.html_url ?? null;
    if (chosen.conclusion === "success") {
      return { state: "passed", runUrl };
    }
    return {
      state: "failed",
      runUrl,
      conclusion: chosen.conclusion ?? "unknown",
    };
  }

  async listArtifacts(input: {
    owner: string;
    repo: string;
    runId: number;
  }): Promise<ToolReportArtifact[]> {
    const res = await this.call(
      "GET",
      `/repos/${input.owner}/${input.repo}/actions/runs/${input.runId}/artifacts?per_page=100`,
    );
    if (!res.ok) {
      return this.fail(
        `could not list run ${input.runId}'s artifacts on ${input.owner}/${input.repo}`,
        res,
      );
    }
    const body = (await res.json()) as {
      artifacts: Array<{
        id: number;
        name: string;
        size_in_bytes: number;
        expired: boolean;
      }>;
    };
    return body.artifacts.map((a) => ({
      id: a.id,
      name: a.name,
      sizeInBytes: a.size_in_bytes,
      expired: a.expired,
    }));
  }

  async downloadArtifactZip(input: {
    owner: string;
    repo: string;
    artifactId: number;
  }): Promise<Uint8Array> {
    const res = await this.call(
      "GET",
      `/repos/${input.owner}/${input.repo}/actions/artifacts/${input.artifactId}/zip`,
    );
    if (!res.ok) {
      return this.fail(
        `could not download artifact ${input.artifactId} on ${input.owner}/${input.repo}`,
        res,
      );
    }
    return new Uint8Array(await res.arrayBuffer());
  }
}
