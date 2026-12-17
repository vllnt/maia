import { it } from "@effect/vitest";
import { type Session, sessionSchema } from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import { makePreviewProofs } from "../../preview-proof/index.js";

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

const sessionAt = (revision: string): Session =>
  sessionSchema.parse({
    createdAt: at,
    id: "session_01",
    projectId: "project_01",
    revision,
    schemaVersion: 4,
    state: "idle",
    updatedAt: at,
    workspaceId: "workspace_01",
    workspaceRevision: "1",
  });

/** A Node whose preview mints real proofs, over a worktree the test moves. */
const minting = () => {
  const state = {
    actorId: "actor_local_user",
    /** A receipt and an undo that fail, as when the Session moved and its worktree left. */
    recordFails: false,
    records: 0,
    revision: "4",
    rewinds: 0,
  };
  const services = (): CheckpointServices => ({
    actorId: state.actorId,
    checkpoints: {
      exclusive: (_sessionId, effect) => effect,
      list: untouched,
      review: () =>
        Effect.succeed({
          changes: [],
          checkpointRevision: confirmation.checkpointRevision,
          totalChanges: 0,
          unsaved: [],
          worktreeTree: confirmation.worktreeTree,
        }),
      rewind: () =>
        Effect.sync(() => {
          state.rewinds += 1;
          return "2";
        }),
      trim: () => Effect.void,
      undo: () =>
        Effect.fail(
          makeNodeRuntimeError(
            "configuration_invalid",
            "The worktree is archived.",
          ),
        ),
    },
    database: {
      previewProofs: makePreviewProofs(new Uint8Array(32).fill(3)),
      sessionWorktrees: {
        recordRewind: () =>
          state.recordFails
            ? Effect.fail(
                makeNodeRuntimeError(
                  "storage_conflict",
                  "The Session changed during the rewind; the Node put its files back.",
                ),
              )
            : Effect.sync(() => {
                state.records += 1;
                return { ...replayed, delivery: "new" as const };
              }),
        replayRewind: () => Effect.undefined,
        turnActive: () => Effect.succeed(false),
      },
      showSession: () => Effect.succeed({ session: sessionAt(state.revision) }),
    },
  });
  const preview = executeCheckpointRequest(services(), {
    method: "session.checkpoint.rewind.preview",
    parameters: {
      checkpointId: "1",
      commandId: "command_rewind",
      sessionId: "session_01",
    },
  }).pipe(
    Effect.map((previewed) => {
      if (previewed.method !== "session.checkpoint.rewind.preview")
        throw new Error("Not a preview.");
      const {
        changes: _c,
        method: _m,
        totalChanges: _t,
        unsaved: _u,
        ...kept
      } = previewed;
      return kept;
    }),
  );
  const confirm = (parameters: typeof confirmation) =>
    executeCheckpointRequest(services(), {
      method: "session.checkpoint.rewind.confirm",
      parameters,
    });
  return { confirm, preview, state };
};

const tampered = (value: string) =>
  `${value.slice(0, -1)}${value.endsWith("0") ? "1" : "0"}`;

describe("a rewind confirmation against its preview", () => {
  it.effect("rewinds and records a fresh preview's confirmation", () =>
    Effect.gen(function* () {
      const node = minting();
      const result = yield* node.confirm(yield* node.preview);
      expect(result).toMatchObject({ delivery: "new" });
      expect([node.state.rewinds, node.state.records]).toEqual([1, 1]);
    }),
  );

  it.effect("refuses a confirmation after its preview expired", () =>
    Effect.gen(function* () {
      const node = minting();
      const minted = yield* node.preview;
      yield* TestClock.adjust("30 seconds");
      const refused = yield* Effect.flip(node.confirm(minted));
      expect(refused).toMatchObject({
        code: "storage_conflict",
        message: expect.stringContaining("has expired") as unknown,
      });
      expect(node.state.rewinds).toBe(0);
    }),
  );

  it.effect.each([
    "proof",
    "inputDigest",
    "checkpointRevision",
    "worktreeTree",
    "validUntil",
  ] as const)(
    "refuses a confirmation whose %s differs from the preview's",
    (field) =>
      Effect.gen(function* () {
        const node = minting();
        const minted = yield* node.preview;
        const refused = yield* Effect.flip(
          node.confirm({ ...minted, [field]: tampered(minted[field]) }),
        );
        expect(refused).toMatchObject({ code: "storage_conflict" });
        expect(node.state.rewinds).toBe(0);
      }),
  );

  it.effect("refuses a confirmation by another actor than the preview's", () =>
    Effect.gen(function* () {
      const node = minting();
      const minted = yield* node.preview;
      node.state.actorId = "actor_other";
      const refused = yield* Effect.flip(node.confirm(minted));
      expect(refused).toMatchObject({ code: "storage_conflict" });
      expect(node.state.rewinds).toBe(0);
    }),
  );

  it.effect(
    "refuses a confirmation once the Session moved past the preview's revision",
    () =>
      Effect.gen(function* () {
        const node = minting();
        const minted = yield* node.preview;
        node.state.revision = "5";
        const refused = yield* Effect.flip(node.confirm(minted));
        expect(refused).toMatchObject({
          code: "storage_conflict",
          message: expect.stringContaining(
            "changed since the rewind preview",
          ) as unknown,
          retryable: true,
        });
        expect(node.state.rewinds).toBe(0);
      }),
  );

  it.effect(
    "names the checkpoint that keeps the files when the receipt and the undo both fail",
    () =>
      Effect.gen(function* () {
        const node = minting();
        const minted = yield* node.preview;
        node.state.recordFails = true;
        const refused = yield* Effect.flip(node.confirm(minted));
        expect(refused).toMatchObject({
          code: "repository_invalid",
          message: expect.stringContaining(
            "checkpoint 2 keeps them",
          ) as unknown,
        });
        expect(refused.message).not.toContain("put its files back");
      }),
  );
});
