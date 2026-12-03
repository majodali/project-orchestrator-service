/**
 * The three watch tools (P5-N033, "The three tools"; specification
 * criteria 2, 3, 7 and 8): `watch_set`, `watch_list`, `watch_cancel`.
 * Nothing here writes `orchestration/state.json`: a watch lives in
 * the journal alone (`src/watch/ledger.ts`), one `appendJournalLine`
 * per change, so none of this runs the invariant check or the fire
 * check a state write does.
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { sessionBody } from "../fire/ledger.js";
import {
  getDefaultCommitReader,
  getDefaultGitWriter,
} from "../planRegister/defaultFetcher.js";
import { getDefaultVersionMarker } from "../marker/default.js";
import { getDefaultHeldStateWriter } from "../heldState/default.js";
import { StateStore } from "../model/store.js";
import {
  MailboxCommentError,
  NotAMailboxError,
} from "../wake/mailboxComment.js";
import {
  liveWatches,
  liveWatchesForSession,
  nextWatchId,
  parseWatchJournal,
  recentlyFiredForSession,
  registeredMailboxFor,
} from "./ledger.js";
import {
  WATCH_MAX_LIFETIME_HOURS,
  watchConditionSchema,
  type WatchCondition,
} from "./schema.js";
import { parseWatchSettings } from "./settings.js";
import { defaultWatchRuntime } from "./default.js";
import { runQuietWatchCheck, type WatchRuntime } from "./run.js";

const MAILBOX_REF = /^([\w.-]+)\/([\w.-]+)#\d+$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const nodeId = z
  .string()
  .regex(/^P\d+-N\d+$/, "a node identifier, P<plan>-N<seq>");

export interface WatchToolOptions {
  /** Test-only: the store over a fake repository. Production builds
   * one over the GitHub App. */
  store?: StateStore;
  /** Test-only: the watch check's runtime (settings reader, mailbox
   * comments). Production builds one from `project`. */
  runtime?: WatchRuntime;
  now?: () => Date;
  /** The project this server's endpoint path resolved to; required
   * in production, where `store` and `runtime` are built from it. */
  project?: { owner: string; repo: string };
}

type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

function ok(structuredContent: Record<string, unknown>): ToolResult {
  return {
    content: [
      { type: "text", text: JSON.stringify(structuredContent, null, 2) },
    ],
    structuredContent,
  };
}

function toolError(text: string): ToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

function describeMailboxError(err: unknown): string {
  if (err instanceof NotAMailboxError) return err.message;
  if (err instanceof MailboxCommentError) {
    return `${err.message} (HTTP ${err.status}): ${err.body}`;
  }
  if (err instanceof Error) return err.message;
  return String(err);
}

function isoNoMillis(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function conditionAnswer(condition: WatchCondition): Record<string, unknown> {
  return { ...condition };
}

export function registerWatchTools(
  server: McpServer,
  options: WatchToolOptions = {},
): void {
  const now = options.now ?? (() => new Date());

  const requireProject = (): { owner: string; repo: string } => {
    if (!options.project) {
      throw new Error(
        "registerWatchTools: no project resolved (internal error — the route must resolve a project before building the server)",
      );
    }
    return options.project;
  };

  const store = (): StateStore =>
    options.store ??
    (() => {
      const { owner, repo } = requireProject();
      return new StateStore({
        reader: getDefaultCommitReader(owner, repo),
        writer: getDefaultGitWriter(owner, repo),
        now,
        marker: getDefaultVersionMarker(),
        held: getDefaultHeldStateWriter(),
      });
    })();

  const runtime = (): WatchRuntime =>
    options.runtime ?? defaultWatchRuntime(requireProject(), now);

  const run = async (fn: () => Promise<ToolResult>): Promise<ToolResult> => {
    try {
      return await fn();
    } catch (err) {
      return toolError(err instanceof Error ? err.message : String(err));
    }
  };

  server.registerTool(
    "watch_set",
    {
      title: "Set a watch",
      description:
        "Sets a watch on a node: when `condition` comes true, the service " +
        "comments on the caller's registered mailbox, carrying the watch's " +
        "identifier and nothing else. The first call from a session body " +
        "registers its mailbox; a later one may omit `mailbox` and reuses the " +
        "registered one, or names a different pull request to replace it. " +
        "Refused, naming why, when the caller has no registered mailbox and " +
        "names none, when the named pull request is not open, not a draft, or " +
        "is a node's own pull request, when the watch tier is off, or when " +
        `the expiry is not within the next ${WATCH_MAX_LIFETIME_HOURS} hours.`,
      inputSchema: {
        node: nodeId,
        condition: watchConditionSchema,
        reason: z.string().min(1).describe("Why, in one sentence."),
        expiresAt: z
          .string()
          .regex(TIMESTAMP, "a UTC timestamp, YYYY-MM-DDThh:mm:ssZ"),
        repeating: z.boolean().optional(),
        mailbox: z
          .string()
          .regex(MAILBOX_REF, "owner/repo#number")
          .optional()
          .describe(
            "A draft, open pull request to comment on; omit to reuse the " +
              "mailbox already registered for this session.",
          ),
        session: z
          .string()
          .min(1)
          .describe(
            "Who is setting the watch: required, since the service matches " +
              "the caller's own mailbox and later watches by this.",
          ),
      },
    },
    async (input) =>
      run(async () => {
        const body = sessionBody(input.session);
        if (body === null) {
          return toolError(
            `refused: ${input.session} does not carry a session body the service can match (src/fire/ledger.ts, sessionBody)`,
          );
        }

        const read = await store().read();
        if (read.state === null) {
          return toolError(
            `orchestration/state.json at ${read.sha} does not validate`,
          );
        }
        const state = read.state;
        if (!state.nodes.some((n) => n.id === input.node)) {
          return toolError(`no node ${input.node}`);
        }

        const settings = await (async () => {
          try {
            const text = await runtime().settingsReader.readFileAtSha(
              read.sha,
              "orchestration/orchestrator.json",
            );
            return parseWatchSettings(text);
          } catch {
            return parseWatchSettings(null);
          }
        })();
        if (!settings.enabled) {
          return toolError(
            "refused: the watch tier is off (watch.enabled is false). Nothing was recorded.",
          );
        }

        const nowDate = now();
        const expiresDate = new Date(input.expiresAt);
        const maxExpiry = new Date(
          nowDate.getTime() + WATCH_MAX_LIFETIME_HOURS * 3600_000,
        );
        if (
          !(expiresDate.getTime() > nowDate.getTime()) ||
          expiresDate.getTime() > maxExpiry.getTime()
        ) {
          return toolError(
            `refused: expiresAt must be in the future and within ${WATCH_MAX_LIFETIME_HOURS} hours of now. Nothing was recorded.`,
          );
        }

        const journalText = await store().readJournalAt(read.sha);
        const parsed = parseWatchJournal(journalText);
        const registered = registeredMailboxFor(parsed.mailboxRegistered, body);

        let mailbox: string;
        let needsRegister = false;
        if (input.mailbox !== undefined) {
          mailbox = input.mailbox;
          if (state.tasks.some((t) => t.pr === mailbox)) {
            return toolError(
              `refused: ${mailbox} is a node's own pull request, never a mailbox. Nothing was recorded.`,
            );
          }
          const m = MAILBOX_REF.exec(mailbox)!;
          try {
            await runtime()
              .getMailboxComments(m[1]!, m[2]!)
              .checkOpenDraft(mailbox);
          } catch (err) {
            return toolError(
              `refused: ${describeMailboxError(err)}. Nothing was recorded.`,
            );
          }
          needsRegister = registered !== mailbox;
        } else {
          if (registered === null) {
            return toolError(
              "refused: no mailbox is registered for this session; pass `mailbox`. Nothing was recorded.",
            );
          }
          mailbox = registered;
        }

        const id = nextWatchId(parsed.watchSet);
        const ts = isoNoMillis(nowDate);
        if (needsRegister) {
          await store().appendJournalLine(
            `mailbox registered for ${body}`,
            () =>
              JSON.stringify({
                ts,
                event: "mailbox-registered",
                sessionBody: body,
                mailbox,
              }),
          );
        }
        await store().appendJournalLine(
          `${id}: watch set on ${input.node}`,
          () =>
            JSON.stringify({
              ts,
              event: "watch-set",
              id,
              node: input.node,
              condition: input.condition,
              session: input.session,
              sessionBody: body,
              mailbox,
              reason: input.reason,
              expiresAt: input.expiresAt,
              repeating: input.repeating ?? false,
            }),
        );

        return ok({
          id,
          node: input.node,
          condition: conditionAnswer(input.condition),
          mailbox,
          reason: input.reason,
          expiresAt: input.expiresAt,
          repeating: input.repeating ?? false,
        });
      }),
  );

  server.registerTool(
    "watch_list",
    {
      title: "List a session's watches",
      description:
        "Answers the caller's own live watches and those fired within the " +
        "last six hours, each with node, condition, reason, set time, " +
        "expiry and, for a fired one, its cause and fire time. A session " +
        "body matching no watch is answered nothing.",
      inputSchema: {
        session: z
          .string()
          .min(1)
          .describe("Whose watches to answer: matched by session body."),
      },
    },
    async (input) =>
      run(async () => {
        const body = sessionBody(input.session);
        if (body === null) return ok({ live: [], fired: [] });

        const read = await store().read();
        if (read.state === null) {
          return toolError(
            `orchestration/state.json at ${read.sha} does not validate`,
          );
        }
        const journalText = await store().readJournalAt(read.sha);
        const parsed = parseWatchJournal(journalText);
        const nowDate = now();

        return ok({
          live: liveWatchesForSession(parsed, body, nowDate).map((w) => ({
            id: w.id,
            node: w.node,
            condition: conditionAnswer(w.condition),
            reason: w.reason,
            setAt: w.setAt,
            expiresAt: w.expiresAt,
            repeating: w.repeating,
            mailbox: w.mailbox,
          })),
          fired: recentlyFiredForSession(parsed, body, nowDate).map((f) => ({
            id: f.id,
            node: f.node,
            condition: conditionAnswer(f.condition),
            reason: f.reason,
            setAt: f.setAt,
            expiresAt: f.expiresAt,
            cause: f.cause,
            firedAt: f.firedAt,
          })),
        });
      }),
  );

  server.registerTool(
    "watch_cancel",
    {
      title: "Cancel a watch",
      description:
        "Cancels one of the caller's own live watches. Refuses another " +
        "session's, naming it.",
      inputSchema: {
        id: z.string().regex(/^WA-\d{3,}$/),
        session: z.string().min(1),
      },
    },
    async (input) =>
      run(async () => {
        const body = sessionBody(input.session);
        if (body === null) {
          return toolError(
            `refused: ${input.session} does not carry a session body the service can match`,
          );
        }

        const read = await store().read();
        if (read.state === null) {
          return toolError(
            `orchestration/state.json at ${read.sha} does not validate`,
          );
        }
        const journalText = await store().readJournalAt(read.sha);
        const parsed = parseWatchJournal(journalText);
        const watch = liveWatches(parsed, now()).find((w) => w.id === input.id);
        if (!watch) return toolError(`no live watch ${input.id}`);
        if (watch.sessionBody !== body) {
          return toolError(`refused: ${input.id} belongs to another session`);
        }

        await store().appendJournalLine(`${input.id}: watch cancelled`, () =>
          JSON.stringify({
            ts: isoNoMillis(now()),
            event: "watch-cancelled",
            id: input.id,
            session: input.session,
          }),
        );

        return ok({
          cancelled: {
            id: watch.id,
            node: watch.node,
            condition: conditionAnswer(watch.condition),
            reason: watch.reason,
          },
        });
      }),
  );

  server.registerTool(
    "watch_check_quiet",
    {
      title: "Evaluate the quiet condition",
      description:
        "Evaluates every live `quiet` watch against how long its node has " +
        "gone unwritten, firing the wake comment for any that have come " +
        "true. `quiet` is the one condition never matched by a write; this " +
        "is its only evaluator (specification criterion 4, D335), meant for " +
        "the triager's hourly Schedule-triggered run. A no-op while the " +
        "watch tier is off. Takes no input and answers nothing useful to " +
        "read; the caller learns what fired, if anything, from `watch_list`.",
      inputSchema: {},
    },
    async () =>
      run(async () => {
        await runQuietWatchCheck(store(), runtime());
        return ok({ checked: true });
      }),
  );
}
