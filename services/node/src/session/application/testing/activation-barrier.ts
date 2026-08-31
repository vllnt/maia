import { rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors.js";

const barrierFileName = (sessionId: string): string =>
  `session-activation-${sessionId}.barrier`;

export const sessionActivationBarrierPath = (
  runtimeDirectory: string,
  sessionId: string,
): string => join(runtimeDirectory, barrierFileName(sessionId));

const writeBarrier = (
  finalPath: string,
  contents: string,
): Effect.Effect<void, NodeRuntimeError> => {
  const temporaryPath = `${finalPath}.${String(process.pid)}.tmp`;
  return Effect.tryPromise({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "internal_error",
        "The session lifecycle test barrier could not be written.",
      ),
    try: async () => {
      try {
        await writeFile(temporaryPath, contents, {
          encoding: "utf8",
          flag: "wx",
          mode: 0o600,
        });
        await rename(temporaryPath, finalPath);
      } catch (error) {
        await unlink(temporaryPath).catch(() => false);
        throw error;
      }
    },
  });
};

export const writeSessionActivationBarrier = Effect.fn(
  "Session.writeActivationBarrier",
)(function* (
  runtimeDirectory: string,
  sessionId: string,
): Effect.fn.Return<void, NodeRuntimeError> {
  if (
    process.env.MAIA_NODE_TEST_MODE !== "1" ||
    process.env.MAIA_NODE_TEST_SESSION_ACTIVATION_BARRIER !== "1"
  ) {
    return;
  }
  yield* writeBarrier(
    sessionActivationBarrierPath(runtimeDirectory, sessionId),
    `${sessionId}\n`,
  );
});

export const writeSessionTurnRunningBarrier = Effect.fn(
  "Session.writeTurnRunningBarrier",
)(function* (
  runtimeDirectory: string,
  turnId: string,
): Effect.fn.Return<void, NodeRuntimeError> {
  if (
    process.env.MAIA_NODE_TEST_MODE !== "1" ||
    process.env.MAIA_NODE_TEST_SESSION_TURN_BARRIER !== "1"
  ) {
    return;
  }
  yield* writeBarrier(
    join(runtimeDirectory, `session-turn-running-${turnId}.barrier`),
    `${turnId}\n`,
  );
});

export const writeSessionTurnBarrier = Effect.fn("Session.writeTurnBarrier")(
  function* (
    runtimeDirectory: string,
    turnId: string,
  ): Effect.fn.Return<void, NodeRuntimeError> {
    if (
      process.env.MAIA_NODE_TEST_MODE !== "1" ||
      process.env.MAIA_NODE_TEST_SESSION_TURN_BARRIER !== "1"
    ) {
      return;
    }
    yield* writeBarrier(
      join(runtimeDirectory, `session-turn-${turnId}.barrier`),
      `${turnId}\n`,
    );
  },
);

export const writeSessionReconciliationBarrier = Effect.fn(
  "Session.writeReconciliationBarrier",
)(function* (
  runtimeDirectory: string,
): Effect.fn.Return<void, NodeRuntimeError> {
  if (
    process.env.MAIA_NODE_TEST_MODE !== "1" ||
    process.env.MAIA_NODE_TEST_SESSION_RECONCILIATION_BARRIER !== "1"
  ) {
    return;
  }
  yield* writeBarrier(
    join(runtimeDirectory, "session-reconciliation.barrier"),
    "reconciled\n",
  );
});
