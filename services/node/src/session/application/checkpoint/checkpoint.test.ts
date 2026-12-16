import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import {
  type CheckpointServices,
  executeCheckpointRequest,
  isSessionCheckpointRequest,
} from "./checkpoint.js";

const at = "2026-12-16T12:00:00.000Z";

const confirmation = {
  checkpointId: "1",
  checkpointRevision: "a".repeat(40),
  commandId: "command_rewind",
  expectedRevision: "4",
  inputDigest: "c".repeat(64),
  proof: "p".repeat(43),
  sessionId: "session_01",
  validUntil: at,
  worktreeTree: "b".repeat(40),
};

const replayed = {
  checkpointId: "1",
  delivery: "duplicate",
  kept: "2",
  method: "session.checkpoint.rewind.confirm",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_rewind",
    createdAt: at,
    eventCursor: "9",
    method: "session.checkpoint.rewind.confirm",
    receiptId: "receipt_rewind",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "session_01", type: "session" },
    updatedAt: at,
  },
  sessionId: "session_01",
} as const;

const untouched = () => Effect.die(new Error("Not reached."));

/** Services whose every write dies, so a test proves which ones a request reaches. */
const services = (prior?: typeof replayed): CheckpointServices => ({
  actorId: "actor_local_user",
  database: {
    previewProofs: { matches: () => false, seal: () => "unused" },
    sessionWorktrees: {
      recordRewind: untouched,
      replayRewind: () => Effect.succeed(prior),
      turnActive: untouched,
    },
    showSession: untouched,
  },
});

describe("a coding Session's checkpoint request", () => {
  it("names the three checkpoint methods and no other", () => {
    expect(
      [
        "session.checkpoint.list",
        "session.checkpoint.rewind.preview",
        "session.checkpoint.rewind.confirm",
        "session.fork",
      ].map((method) => isSessionCheckpointRequest({ method })),
    ).toEqual([true, true, true, false]);
  });

  it.effect(
    "refuses on a Node that runs no coding Session, which keeps no checkpoints",
    () =>
      Effect.gen(function* () {
        const refused = yield* Effect.flip(
          executeCheckpointRequest(services(), {
            method: "session.checkpoint.list",
            parameters: { sessionId: "session_01" },
          }),
        );
        expect(refused).toMatchObject({
          code: "configuration_invalid",
          message: expect.stringContaining("keeps no checkpoints") as unknown,
        });
      }),
  );

  it.effect(
    "replays a command's recorded rewind without its proof, the Session or the worktree",
    () =>
      Effect.gen(function* () {
        const result = yield* executeCheckpointRequest(services(replayed), {
          method: "session.checkpoint.rewind.confirm",
          parameters: confirmation,
        });
        expect(result).toEqual(replayed);
      }),
  );
});
