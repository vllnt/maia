import { Effect } from "effect";

import { driver, launched } from "../../testing/orchestrator.js";
import { sessionPrincipalFixture } from "../../testing/session-principal.js";

type Fixture = Effect.Success<typeof sessionPrincipalFixture>;

export const errorOf = (
  effect: Effect.Effect<unknown, { readonly code: string }>,
) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.code),
  );

type SessionOptions = {
  readonly capacity?: number;
  readonly start: boolean;
};

/** An executor Session the operator created; `start` runs it, as the fake runtime reports it started at once. */
export const createSession = (
  node: Fixture,
  { capacity = 4, start }: SessionOptions,
) =>
  Effect.gen(function* () {
    const connectionId = yield* node.connection(capacity);
    const created = yield* node.operator({
      method: "session.create",
      parameters: {
        commandId: "command_create",
        connectionId,
        expectedRevision: "0",
        workspaceId: node.workspaceId,
      },
    });
    if (created.method !== "session.create")
      return yield* Effect.die("Expected a created Session.");
    const sessionId = created.session.id;
    if (start)
      yield* node.operator({
        method: "session.start",
        parameters: {
          commandId: "command_start",
          expectedRevision: created.session.revision,
          sessionId,
        },
      });
    return sessionId;
  });

export const revisionOf = (node: Fixture, sessionId: string) =>
  Effect.map(node.database.showSession(sessionId), ({ session }) => session);

/** A started Session the operator then stopped. */
export const stoppedSession = (node: Fixture) =>
  Effect.gen(function* () {
    const sessionId = yield* createSession(node, { start: true });
    const running = yield* revisionOf(node, sessionId);
    yield* node.operator({
      method: "session.stop",
      parameters: {
        commandId: "command_stop",
        expectedRevision: running.revision,
        sessionId,
      },
    });
    return sessionId;
  });

export const sendAt = (sessionId: string, expectedRevision: string) =>
  ({
    method: "turn.send",
    parameters: {
      commandId: "command_send",
      expectedRevision,
      input: { text: "Run the tests.", type: "text" },
      sessionId,
    },
  }) as const;

/** The turns a Session holds: the one running and the ones queued. */
export const turnsOf = (node: Fixture, sessionId: string) =>
  Effect.map(
    node.database.readTurnQueue(sessionId),
    ({ activeTurn, queue }) => [
      ...(activeTurn === undefined ? [] : [activeTurn.id]),
      ...queue.map(({ id }) => id),
    ],
  );

export const launchesOf = (node: Fixture, sessionId: string) =>
  node.executors.launched.filter((launch) => launch.sessionId === sessionId)
    .length;

export const childFixture = Effect.gen(function* () {
  const node = yield* sessionPrincipalFixture;
  const connectionId = yield* node.connection(8);
  const parent = yield* launched(node, "command_parent", "orchestrator");
  const drive = driver(node, parent);
  const child = yield* drive.create("command_child", { connectionId });
  yield* drive.start(child, "command_child_start");
  const running = yield* revisionOf(node, child.id);
  yield* node.operator({
    method: "session.stop",
    parameters: {
      commandId: "command_child_stop",
      expectedRevision: running.revision,
      sessionId: child.id,
    },
  });
  return { ...node, child, parent };
});
