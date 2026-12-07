import {
  type Session,
  type SessionShowParameters,
  type SessionShowResult,
  sessionShowResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { CallerOperations } from "../../runtime/node-api/request/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import type { SessionWorktreeService } from "../worktree/index.js";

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

const callerCanReadWorktreePath = Effect.map(
  CallerOperations,
  (caller) =>
    caller.kind === "operator" ||
    (caller.kind === "role" && caller.role === "operator"),
);

/** The operator's Session read can opt in to the path of a verified worktree. */
export const showSessionWithWorktree = (
  services: {
    readonly database: NodeDatabaseResource;
    readonly worktrees?: SessionWorktreeService;
  },
  parameters: SessionShowParameters,
) =>
  Effect.gen(function* () {
    const result = yield* showSessionHolding(services.database, parameters);
    const { workspaceId, worktree } = result.session;
    if (
      parameters.includeWorktreePath !== true ||
      services.worktrees === undefined ||
      worktree === undefined ||
      worktree.state === "removed"
    )
      return result;
    if (!(yield* callerCanReadWorktreePath)) return result;
    const path = yield* services.worktrees.path(workspaceId);
    if (path === undefined) return result;
    const withPath = {
      ...result,
      session: { ...result.session, worktree: { ...worktree, path } },
    };
    return sessionShowResultSchema.safeParse(withPath).success
      ? withPath
      : result;
  });
