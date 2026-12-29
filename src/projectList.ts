/**
 * The deployment's served project list, when it is backed by a
 * checked file rather than only `MCP_PROJECTS` (node P6-N087): reads
 * `orchestration/projects.json` from the anchor repository — the
 * first item of the environment list, `src/projects.ts`'s own
 * `loadProjectList` — at its default-branch head, through the same
 * `CommitReader` `src/settingsFile.ts` reads the settings file with.
 *
 * The anchor is always served, file or no file, so a mistake in the
 * file can never lock the service out of the repository it lives in.
 * `src/projects.ts` is **not changed**: this module reads it, never
 * edits it, and a deployment with no file still serves exactly what
 * it serves today, down to the refusal texts, whenever the file is
 * absent (a 404) or no anchor can be read from the environment at
 * all. A read that fails for any other reason — a transport error,
 * the GitHub App not configured — falls back to the environment list
 * too, naming why; only a file that *exists and is malformed* refuses
 * outright, since a silent fallback there would let an edit change
 * what is served without saying so.
 */

import { loadProjectList, parseProjectId, projectId } from "./projects.js";
import type { Project } from "./projects.js";
import { getDefaultCommitReader } from "./planRegister/defaultFetcher.js";
import { GithubFetchError } from "./planRegister/registerFetcher.js";
import type { CommitReader } from "./planRegister/registerFetcher.js";
import { logProjectList } from "./model/writeLog.js";

export const PROJECTS_PATH = "orchestration/projects.json";
export const PROJECT_LIST_TTL_MS = 60_000;
export const MAX_PROJECTS = 50;

export interface ResolvedProjectList {
  readonly projects: readonly Project[];
  readonly anchor: Project;
  readonly source: "file" | "environment";
  /** The commit the file was read at; null for "environment". */
  readonly sha: string | null;
  /** Why the environment list stands although a read was attempted;
   * null when nothing failed. Never a token and never a URL. */
  readonly fallback: string | null;
}

export type ProjectListResolution =
  { ok: true; list: ResolvedProjectList } | { ok: false; missing: string[] };

/** One memo entry: the promise every caller within the TTL window
 * awaits (so a resolve already in flight is never started twice) and
 * when it was started, for the TTL check above it. */
interface CacheEntry {
  promise: Promise<ProjectListResolution>;
  takenAt: number;
}

export type ProjectListCache = Map<string, CacheEntry>;

const defaultCache: ProjectListCache = new Map();

/** Clears the module's own memo: every test that resolves the list
 * either gives its own `cache` through `ResolveProjectListOptions` or
 * calls this first, so no test shares a resolution with another —
 * matches `resetDefaultRegisterFetcherForTests` in
 * `src/planRegister/defaultFetcher.ts`. Not used, and not needed, by
 * any production code path. */
export function resetProjectListCacheForTests(): void {
  defaultCache.clear();
}

export interface ResolveProjectListOptions {
  env?: NodeJS.ProcessEnv;
  readerFor?: (owner: string, repo: string) => CommitReader;
  now?: () => Date;
  cache?: ProjectListCache;
}

/** `orchestration/projects.json`'s raw text at one commit, or null
 * when the file does not exist there: the shape of `readSettingsText`
 * in `src/settingsFile.ts`, line for line. Never throws past a
 * missing-file 404. */
export async function readProjectsFileText(
  reader: CommitReader,
  sha: string,
): Promise<string | null> {
  try {
    return await reader.readFileAtSha(sha, PROJECTS_PATH);
  } catch (err) {
    if (err instanceof GithubFetchError && err.status === 404) return null;
    throw err;
  }
}

function refusal(where: string, requirement: string, found: string): string {
  return `${where} (requires ${requirement}; got ${found})`;
}

/**
 * Pure: no git, no environment. `where` is the phrase a refusal names
 * the file by — `orchestration/projects.json in <anchor> at <sha>`.
 * The file's schema: a JSON object whose `projects` key is an array
 * of 1 to `MAX_PROJECTS` strings, each `owner/repo` after trimming,
 * with no duplicate. Any other key is ignored, so the owner may
 * annotate the file later without a code change.
 */
export function parseProjectsFile(
  text: string,
  where: string,
): { ok: true; projects: Project[] } | { ok: false; missing: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return {
      ok: false,
      missing: [
        refusal(
          where,
          "valid JSON",
          `a parse error (${err instanceof Error ? err.message : String(err)})`,
        ),
      ],
    };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      missing: [
        refusal(
          where,
          "a JSON object",
          Array.isArray(parsed) ? "an array" : `${typeof parsed}`,
        ),
      ],
    };
  }

  const body = parsed as Record<string, unknown>;
  const rawProjects = body.projects;
  if (rawProjects === undefined) {
    return {
      ok: false,
      missing: [refusal(where, 'a "projects" key', "none")],
    };
  }
  if (!Array.isArray(rawProjects)) {
    return {
      ok: false,
      missing: [
        refusal(where, '"projects" to be an array', typeof rawProjects),
      ],
    };
  }
  if (rawProjects.length === 0) {
    return {
      ok: false,
      missing: [refusal(where, "at least one project", "an empty array")],
    };
  }
  if (rawProjects.length > MAX_PROJECTS) {
    return {
      ok: false,
      missing: [
        refusal(
          where,
          `at most ${MAX_PROJECTS} projects`,
          `${rawProjects.length}`,
        ),
      ],
    };
  }

  const seen = new Set<string>();
  const projects: Project[] = [];
  for (const item of rawProjects) {
    if (typeof item !== "string") {
      return {
        ok: false,
        missing: [refusal(where, '"owner/repo" strings', `a ${typeof item}`)],
      };
    }
    const project = parseProjectId(item);
    if (!project) {
      return {
        ok: false,
        missing: [refusal(where, '"owner/repo" items', JSON.stringify(item))],
      };
    }
    const key = projectId(project);
    if (seen.has(key)) {
      return {
        ok: false,
        missing: [refusal(where, "no duplicate", `duplicate ${key}`)],
      };
    }
    seen.add(key);
    projects.push(project);
  }

  return { ok: true, projects };
}

/** The anchor is always in the resolved list: prepended when the
 * file does not list it, left in place when it does. */
function ensureAnchorIncluded(projects: Project[], anchor: Project): Project[] {
  const anchorKey = projectId(anchor);
  return projects.some((p) => projectId(p) === anchorKey)
    ? projects
    : [anchor, ...projects];
}

/** Why the environment list stands although a read was attempted:
 * never a token and never a URL — the error's own class and message
 * alone, bounded the way every other logged error message is. */
function describeFailure(err: unknown): string {
  if (err instanceof GithubFetchError) {
    return `GitHub answered ${err.status}`;
  }
  const message = err instanceof Error ? err.message : String(err);
  return message.slice(0, 200);
}

async function doResolve(
  anchor: Project,
  envProjects: Project[],
  readerFor: (owner: string, repo: string) => CommitReader,
): Promise<ProjectListResolution> {
  const startedAt = Date.now();
  const anchorId = projectId(anchor);
  const log = (
    source: "file" | "environment",
    sha: string | null,
    fallback: string | null,
  ) =>
    logProjectList({
      anchor: anchorId,
      source,
      sha,
      fallback,
      ms: Date.now() - startedAt,
    });

  try {
    const reader = readerFor(anchor.owner, anchor.repo);
    const { sha } = await reader.resolveRef();
    const text = await readProjectsFileText(reader, sha);
    if (text === null) {
      // No file: today's behaviour, down to the texts (criterion 3).
      log("environment", null, null);
      return {
        ok: true,
        list: {
          projects: envProjects,
          anchor,
          source: "environment",
          sha: null,
          fallback: null,
        },
      };
    }

    const where = `${PROJECTS_PATH} in ${anchorId} at ${sha}`;
    const parsed = parseProjectsFile(text, where);
    if (!parsed.ok) {
      // Present and malformed: refuses outright, never falls back
      // quietly (criterion 4).
      log("file", sha, null);
      return { ok: false, missing: parsed.missing };
    }

    log("file", sha, null);
    return {
      ok: true,
      list: {
        projects: ensureAnchorIncluded(parsed.projects, anchor),
        anchor,
        source: "file",
        sha,
        fallback: null,
      },
    };
  } catch (err) {
    // A transport error, a rate limit, the GitHub App not configured
    // at all: the environment list stands, named (criterion 5).
    const fallback = describeFailure(err);
    log("environment", null, fallback);
    return {
      ok: true,
      list: {
        projects: envProjects,
        anchor,
        source: "environment",
        sha: null,
        fallback,
      },
    };
  }
}

/**
 * The served list this request resolves against. The anchor is the
 * first item of `loadProjectList(env)`'s own list — so `MCP_PROJECT`
 * alone names one too — and is always in the answer, file or no file.
 * Memoised per instance, by the anchor, for `PROJECT_LIST_TTL_MS`: a
 * request arriving while a resolve for the same anchor is already in
 * flight awaits that same promise, and a fresh `cache` is never
 * shared with another caller (so no test shares another's memo).
 */
export function resolveProjectList(
  o: ResolveProjectListOptions = {},
): Promise<ProjectListResolution> {
  const env = o.env ?? process.env;
  const now = o.now ?? (() => new Date());
  const cache = o.cache ?? defaultCache;
  const readerFor = o.readerFor ?? getDefaultCommitReader;

  const envList = loadProjectList(env);
  if (!envList.ok) {
    // No anchor to even try reading the file: refuses exactly as
    // today, with no file read attempted.
    return Promise.resolve({ ok: false, missing: envList.missing });
  }
  const anchor = envList.projects[0]!;
  const key = projectId(anchor);
  const nowMs = now().getTime();
  const cached = cache.get(key);
  if (cached && nowMs - cached.takenAt < PROJECT_LIST_TTL_MS) {
    return cached.promise;
  }

  const promise = doResolve(anchor, envList.projects, readerFor);
  cache.set(key, { promise, takenAt: nowMs });
  return promise;
}
