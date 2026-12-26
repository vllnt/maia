import {
  type Session,
  type SessionContextBreakdown,
  type SessionShowParameters,
  type SessionShowResult,
  sessionShowResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";

/** The board tasks each Session holds now, read in one query for every Session asked. */
export type ReadHeldTasks = (
  sessionIds: readonly string[],
) => Effect.Effect<
  ReadonlyMap<string, Pick<Session, "heldTaskCount" | "heldTasks">>,
  NodeRuntimeError
>;

/**
 * A page whose Sessions carry the board tasks each holds now. The
 * `session.show`, `session.list` and `session.wait` results carry them; the
 * stored Session reads every other caller uses leave the board unread.
 */
export const withHeldTasks = <
  TPage extends { readonly items: readonly { readonly id: string }[] },
>(
  read: ReadHeldTasks,
  page: TPage,
): Effect.Effect<TPage, NodeRuntimeError> =>
  page.items.length === 0
    ? Effect.succeed(page)
    : Effect.map(read(page.items.map((session) => session.id)), (held) => ({
        ...page,
        items: page.items.map((session) => ({
          ...session,
          ...held.get(session.id),
        })),
      }));

/** One Session result with the board tasks its Session holds now. */
export const withSessionHeldTasks = <
  TResult extends { readonly session: SessionShowResult["session"] },
>(
  read: ReadHeldTasks,
  result: TResult,
): Effect.Effect<TResult, NodeRuntimeError> =>
  Effect.map(read([result.session.id]), (held) => ({
    ...result,
    session: { ...result.session, ...held.get(result.session.id) },
  }));

/** `session.show`: the stored Session with the board tasks it holds now and its children on other Nodes (D-SPAWN). */
export const showSessionHolding = (
  database: {
    readonly board: { readonly heldTasks: ReadHeldTasks };
    readonly listRemoteChildren: (
      parentSessionId: string,
    ) => Effect.Effect<
      NonNullable<SessionShowResult["remoteChildren"]>,
      NodeRuntimeError
    >;
    readonly showSession: (
      sessionId: string,
    ) => Effect.Effect<SessionShowResult, NodeRuntimeError>;
  },
  { sessionId }: { readonly sessionId: string },
): Effect.Effect<SessionShowResult, NodeRuntimeError> =>
  Effect.flatMap(database.showSession(sessionId), (result) =>
    Effect.zipWith(
      withSessionHeldTasks(database.board.heldTasks, result),
      database.listRemoteChildren(sessionId),
      (held, remoteChildren) =>
        remoteChildren.length === 0 ? held : { ...held, remoteChildren },
    ),
  );

export type SessionShowReads = {
  readonly readContextBreakdown?: (
    sessionId: string,
  ) => Effect.Effect<SessionContextBreakdown | undefined, NodeRuntimeError>;
  readonly readWorktreePath?: (
    workspaceId: string,
  ) => Effect.Effect<string | undefined, NodeRuntimeError>;
};

type SessionShowServices = SessionShowReads & {
  readonly database: Parameters<typeof showSessionHolding>[0];
};

const validOr = (next: SessionShowResult, fallback: SessionShowResult) =>
  sessionShowResultSchema.safeParse(next).success ? next : fallback;

const readOptContext = (
  parameters: SessionShowParameters,
  read?: SessionShowServices["readContextBreakdown"],
) =>
  parameters.includeContextBreakdown === true && read !== undefined
    ? read(parameters.sessionId).pipe(Effect.catch(() => Effect.undefined))
    : Effect.undefined;

/** The operator's Session read can opt in to the worktree path and context breakdown. */
export const showSessionWithWorktree = (
  { database, readContextBreakdown, readWorktreePath }: SessionShowServices,
  parameters: SessionShowParameters,
) =>
  Effect.gen(function* () {
    let result = yield* showSessionHolding(database, parameters);
    const { workspaceId, worktree } = result.session;
    const path =
      parameters.includeWorktreePath === true &&
      readWorktreePath !== undefined &&
      worktree !== undefined &&
      worktree.state !== "removed"
        ? yield* readWorktreePath(workspaceId)
        : undefined;
    if (path !== undefined && worktree !== undefined) {
      const next = { ...result.session, worktree: { ...worktree, path } };
      result = validOr({ ...result, session: next }, result);
    }
    const contextBreakdown = yield* readOptContext(
      parameters,
      readContextBreakdown,
    );
    return contextBreakdown === undefined
      ? result
      : validOr({ ...result, contextBreakdown }, result);
  });
