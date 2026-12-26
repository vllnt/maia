import { DateTime, Effect } from "effect";

import { nodeAutomationActorId } from "../../../node-automation/index.js";
import type { NodeDatabaseResource } from "../../../storage/database/index.js";
import { sessionPrincipalFixture } from "../../testing/session-principal.js";
import { startUsageLimitRecovery } from "../recovery.js";

type Node = Effect.Success<typeof sessionPrincipalFixture>;

/** Sends a turn to the Session and claims its next queued turn. */
const turnActions = (node: Node, sessionId: string) => ({
  send: (commandId: string, text: string) =>
    Effect.gen(function* () {
      const { session } = yield* node.database.showSession(sessionId);
      yield* node.operator({
        method: "turn.send",
        parameters: {
          commandId,
          expectedRevision: session.revision,
          input: { text, type: "text" },
          sessionId,
        },
      });
    }),
  take: (database = node.database) =>
    database
      .claimNextQueuedTurn(sessionId)
      .pipe(
        Effect.flatMap((turn) =>
          turn === undefined
            ? Effect.die("Expected a queued turn.")
            : Effect.succeed(turn),
        ),
      ),
});

/** Chooses what the Session does about its usage limit, and starts the recovery worker. */
const limitActions = (node: Node, sessionId: string) => ({
  action: (choice: "at-reset" | "resume-now" | "snooze") =>
    Effect.gen(function* () {
      const { session } = yield* node.database.showSession(sessionId);
      return yield* node.operator({
        method: "session.usage-limit.set",
        parameters: {
          action: choice,
          commandId: `command_limit_${choice}`,
          expectedRevision: session.revision,
          sessionId,
        },
      });
    }),
  startWorker: (database = node.database) =>
    Effect.flatMap(node.turnsOn(database), (turns) =>
      startUsageLimitRecovery(database, turns),
    ),
});

/** A Session with one queued turn claimed as the turn a usage limit stops. */
export const fixture = Effect.gen(function* () {
  const node = yield* sessionPrincipalFixture;
  const connectionId = yield* node.connection(4);
  const created = yield* node.operator({
    method: "session.create",
    parameters: {
      commandId: "command_create_limit",
      connectionId,
      expectedRevision: "0",
      workspaceId: node.workspaceId,
    },
  });
  if (created.method !== "session.create")
    return yield* Effect.die("Expected a Session.");
  const sessionId = created.session.id;
  const turns = turnActions(node, sessionId);
  yield* turns.send("command_original", "Continue the work.");
  const source = yield* turns.take();
  return {
    ...node,
    ...turns,
    ...limitActions(node, sessionId),
    connectionId,
    read: node.database.showSession(sessionId),
    sessionId,
    source,
  };
});

export type Fixture = Effect.Success<typeof fixture>;

export const future = (milliseconds: number) =>
  DateTime.now.pipe(
    Effect.map((now) =>
      new Date(DateTime.toEpochMillis(now) + milliseconds).toISOString(),
    ),
  );

export const failLimited = (
  node: Fixture,
  resetAt?: string,
  {
    database = node.database,
    replayable = true,
    turnId = node.source.id,
  }: {
    readonly database?: NodeDatabaseResource;
    readonly replayable?: boolean;
    readonly turnId?: string;
  } = {},
) =>
  database.failTurn({
    reason: "runtime_failed",
    state: "failed",
    turnId,
    usageLimit: {
      replayable,
      ...(resetAt === undefined ? {} : { resetAt }),
    },
  });

export const receipts = (node: Fixture, database = node.database) =>
  database
    .listReceipts({
      actor: nodeAutomationActorId("usage-limit", node.sessionId),
      limit: 20,
      method: "turn.send",
    })
    .pipe(Effect.map(({ items }) => items.map(({ commandId }) => commandId)));

/** Holds or lets go the Session's switch fence, as a switch in flight would. */
export const fence = (node: Fixture, held: boolean) => {
  node.raw
    .prepare(
      held
        ? "UPDATE sessions SET switch_fence = 'command_switch' WHERE session_id = ?"
        : "UPDATE sessions SET switch_fence = NULL WHERE session_id = ?",
    )
    .run(node.sessionId);
};

export const receiptOf = (node: Fixture, commandId: string) =>
  node.raw
    .prepare("SELECT 1 FROM command_receipts WHERE command_id = ?")
    .get(commandId);
