import type { Session, SessionShowResult } from "@maiaos/protocol";
import {
  classifyClientError,
  MaiaClientError,
  protocolErrorEnvelopeSchema,
} from "@maiaos/sdk";
import { readEveryPage } from "@maiaos/sdk/browser/effect";
import { Clock, Effect, Result } from "effect";

import {
  attemptNode,
  type Connection,
  type Fault,
  faultOf,
  readNode,
} from "../../connection";
import type { SessionTabReading } from "../../preview-shell/session-tab";
import { readPlacement } from "../machines";

import { readBackgroundJobs } from "./background";

/**
 * A part the Node refused or does not offer stays absent, never a made-up
 * value. Any other fault (busy, offline, full) fails the read, so the tab
 * keeps its last reading while it reads again.
 */
const unlessRefused = <TValue>(
  read: Effect.Effect<TValue, Fault, Connection>,
) =>
  read.pipe(
    Effect.catchIf(
      (fault) => fault === "denied" || fault === "unavailable",
      () => Effect.undefined,
    ),
  );

const INVALID_REPOSITORY = Symbol("invalid repository");

const readGitPart = <TValue>(
  read: Effect.Effect<TValue, unknown, Connection>,
) =>
  unlessRefused(
    read.pipe(
      Effect.catchIf(
        (error) =>
          classifyClientError(error, { mutation: false }).code ===
          "repository_invalid",
        () => Effect.succeed(INVALID_REPOSITORY),
      ),
      Effect.mapError(faultOf),
    ),
  );

const RUNNING = [
  "recovering",
  "running",
  "starting",
  "stopping",
  "waiting-approval",
] as const;
const SETTLED = ["failed", "idle", "interrupted", "stopped"] as const;

/** One page of the direct Maia children in `states` (`session.list` with `parentSessionId`), oldest first. */
const childPage = (
  parentSessionId: string,
  states: readonly Session["state"][],
  afterCursor?: string,
) =>
  readNode((client, options) =>
    client.listSessions(
      {
        ...(afterCursor && { afterCursor }),
        limit: 100,
        parentSessionId,
        states,
      },
      options,
    ),
  );

/**
 * The running children on one page of their own, so a long history never
 * pushes them past the paging cap, and the earlier ones up to the SDK's bound.
 */
const readChildren = (sessionId: string) =>
  Effect.all({
    earlier: readEveryPage((cursor) => childPage(sessionId, SETTLED, cursor)),
    running: childPage(sessionId, RUNNING),
  }).pipe(
    Effect.map(({ earlier, running }) => ({
      earlier: earlier.items,
      more: earlier.more,
      running: running.items,
    })),
  );

/** The parts side by side; the Node reads Git and the diff of a Session with a worktree alone. */
const attemptParts = ({ executor, id: sessionId, worktree }: Session) => {
  const hasWorktree = worktree !== undefined && worktree.state !== "removed";
  return Effect.all(
    {
      background: unlessRefused(readBackgroundJobs(sessionId)),
      children: unlessRefused(readChildren(sessionId)),
      diff: hasWorktree
        ? readGitPart(
            attemptNode((client, o) =>
              client.diffSession({ sessionId, stat: true }, o),
            ),
          )
        : Effect.undefined,
      git: hasWorktree
        ? readGitPart(
            attemptNode((client, o) =>
              client.call("session.git.status", { sessionId }, o),
            ),
          )
        : Effect.undefined,
      placement:
        executor === undefined
          ? Effect.undefined
          : unlessRefused(readPlacement(executor.kind)),
    },
    { concurrency: "unbounded", mode: "result" },
  );
};

const readParts = (shown: SessionShowResult) =>
  Effect.gen(function* () {
    const { contextBreakdown, remoteChildren, session } = shown;
    const parts = yield* attemptParts(session);
    const now = yield* Clock.currentTimeMillis;
    const diff = Result.getOrUndefined(parts.diff);
    const git = Result.getOrUndefined(parts.git);
    const { mcpServers, tools, worktree } = session;
    const others = {
      background: Result.getOrUndefined(parts.background),
      children: Result.getOrUndefined(parts.children),
      ...(contextBreakdown && { contextBreakdown }),
      now,
      placement: Result.getOrUndefined(parts.placement),
      ...(remoteChildren && { remoteChildren }),
      toolSet: { mcpServers, tools },
    };
    const noGit =
      worktree?.state === "removed" ||
      diff === INVALID_REPOSITORY ||
      git === INVALID_REPOSITORY;
    if (noGit) return { ...others, diff: undefined, git: undefined };
    yield* Effect.fromResult(Result.all(parts));
    return {
      ...others,
      diff,
      git,
      ...(worktree?.path && { worktreePath: worktree.path }),
    };
  });

/** Older Nodes reject the extra field before a shell can correlate the response. */
const mayRejectPathOptIn = (error: unknown): boolean => {
  const { code } = classifyClientError(error, { mutation: false });
  if (code === "correlation_mismatch" && error instanceof MaiaClientError) {
    const refusal = protocolErrorEnvelopeSchema.safeParse(error.cause);
    return (
      refusal.success && refusal.data.payload.error.code === "frame_invalid"
    );
  }
  return (
    code === "frame_invalid" ||
    code === "invalid_request" ||
    code === "outcome_unknown" ||
    code === "request_denied"
  );
};

/** One read of the Session tab: the record, then its parts; a refused part leaves the rest, a refused record fails the read. */
export const readSessionTab = (
  sessionId: string,
): Effect.Effect<SessionTabReading, Fault, Connection> =>
  Effect.gen(function* () {
    const shown = yield* attemptNode((client, options) =>
      client.showSession(
        { includeContextBreakdown: true, includeWorktreePath: true, sessionId },
        options,
      ),
    ).pipe(
      Effect.catchIf(mayRejectPathOptIn, () =>
        attemptNode((client, options) =>
          client.showSession({ sessionId }, options),
        ),
      ),
      Effect.mapError(faultOf),
    );
    return yield* readParts(shown);
  });
