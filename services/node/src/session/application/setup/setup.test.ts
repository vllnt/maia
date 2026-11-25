import { it } from "@effect/vitest";
import {
  type Session,
  sessionSchema,
  sessionSetupConfirmResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makePreviewProofs } from "../../preview-proof/index.js";

import { executeSetupRequest, type SetupServices } from "./index.js";

const actorId = "actor_local_user";
const sessionId = "session_setup";
const workspaceId = "workspace_source";
const scriptDigest = "a".repeat(64);

const sessionAt = (revision: string): Session =>
  sessionSchema.parse({
    createdAt: "2026-11-24T08:00:00.000Z",
    id: sessionId,
    projectId: "project_setup",
    revision,
    schemaVersion: 4,
    state: "idle",
    updatedAt: "2026-11-24T08:00:00.000Z",
    workspaceId,
    workspaceRevision: "1",
  });

const confirmed = (commandId: string) =>
  sessionSetupConfirmResultSchema.parse({
    delivery: "new",
    method: "session.setup.confirm",
    receipt: {
      actorId,
      aggregateRevision: "1",
      commandId,
      createdAt: "2026-11-24T08:00:00.000Z",
      eventCursor: "1",
      method: "session.setup.confirm",
      receiptId: `receipt_${commandId}`,
      schemaVersion: 1,
      state: "succeeded",
      target: { id: sessionId, type: "session" },
      updatedAt: "2026-11-24T08:00:00.000Z",
    },
    sessionId,
    setupDigest: scriptDigest,
  });

/** One Project with its approval, one Session at a revision and the confirmations the Node recorded. */
const makeNode = () => {
  const state = {
    approval: undefined as string | undefined,
    approvals: [] as string[],
    receipts: new Map<string, ReturnType<typeof confirmed>>(),
    revision: "3",
    worktree: true,
  };
  const services: SetupServices = {
    actorId,
    database: {
      previewProofs: makePreviewProofs(new Uint8Array(32).fill(5)),
      sessionWorktrees: {
        read: () =>
          Effect.succeed(
            state.worktree ? { sourceWorkspaceId: workspaceId } : undefined,
          ),
        readSetupApproval: () => Effect.succeed(state.approval),
        replaySetupApproval: (identity) =>
          Effect.succeed(state.receipts.get(identity.commandId)),
      },
      showSession: () => Effect.succeed({ session: sessionAt(state.revision) }),
    },
    worktrees: {
      approveSetup: (input) =>
        Effect.sync(() => {
          state.approvals.push(input.setupDigest);
          state.approval = input.setupDigest;
          const result = confirmed(input.commandId);
          state.receipts.set(input.commandId, result);
          return result;
        }),
      reviewSetup: () =>
        Effect.succeed({
          approved: state.approval === scriptDigest,
          ...(state.approval === undefined
            ? {}
            : { previousDigest: state.approval }),
          script: {
            command: ["pnpm", "install"],
            digest: scriptDigest,
            files: [],
          },
          sourceWorkspaceId: workspaceId,
        }),
    },
  };
  return { services, state };
};

const preview = Effect.fn("preview")(function* (
  services: SetupServices,
  commandId = "command_setup",
) {
  const result = yield* executeSetupRequest(services, {
    method: "session.setup.preview",
    parameters: { commandId, sessionId },
  });
  if (result.method !== "session.setup.preview")
    return yield* Effect.die("A preview was expected.");
  return result;
});

const confirm = (
  services: SetupServices,
  minted: Effect.Success<ReturnType<typeof preview>>,
) =>
  executeSetupRequest(services, {
    method: "session.setup.confirm",
    parameters: {
      commandId: minted.commandId,
      expectedRevision: minted.expectedRevision,
      inputDigest: minted.inputDigest,
      proof: minted.proof,
      sessionId: minted.sessionId,
      setupDigest: minted.setupDigest,
      validUntil: minted.validUntil,
    },
  });

describe("Session setup request", () => {
  it.effect(
    "previews the script and confirms it once with the minted proof",
    () =>
      Effect.gen(function* () {
        const { services, state } = makeNode();
        const minted = yield* preview(services);
        expect(minted.approved).toBe(false);
        expect(minted.setup.command).toEqual(["pnpm", "install"]);
        expect(state.approvals).toEqual([]);
        const result = yield* confirm(services, minted);
        expect(result.method).toBe("session.setup.confirm");
        expect(state.approvals).toEqual([scriptDigest]);
      }),
  );

  it.effect("refuses a proof this Node did not mint", () =>
    Effect.gen(function* () {
      const { services, state } = makeNode();
      const minted = yield* preview(services);
      const refused = yield* Effect.flip(
        confirm(services, { ...minted, proof: "forged" }),
      );
      expect(refused.code).toBe("storage_conflict");
      expect(state.approvals).toEqual([]);
    }),
  );

  it.effect("refuses a confirmation after its preview expired", () =>
    Effect.gen(function* () {
      const { services, state } = makeNode();
      const minted = yield* preview(services);
      yield* TestClock.adjust("31 seconds");
      const refused = yield* Effect.flip(confirm(services, minted));
      expect(refused.code).toBe("storage_conflict");
      expect(state.approvals).toEqual([]);
    }),
  );

  it.effect("refuses a preview the Project's approval moved past", () =>
    Effect.gen(function* () {
      const { services, state } = makeNode();
      const minted = yield* preview(services);
      state.approval = "b".repeat(64);
      const refused = yield* Effect.flip(confirm(services, minted));
      expect(refused.code).toBe("storage_conflict");
      expect(state.approvals).toEqual([]);
    }),
  );

  it.effect(
    "refuses a preview the Session's revision moved past, to retry",
    () =>
      Effect.gen(function* () {
        const { services, state } = makeNode();
        const minted = yield* preview(services);
        state.revision = "4";
        const refused = yield* Effect.flip(confirm(services, minted));
        expect(refused.code).toBe("storage_conflict");
        expect(refused.retryable).toBe(true);
        expect(state.approvals).toEqual([]);
      }),
  );

  it.effect("replays a recorded confirmation after its preview expired", () =>
    Effect.gen(function* () {
      const { services, state } = makeNode();
      const minted = yield* preview(services);
      const first = yield* confirm(services, minted);
      yield* TestClock.adjust("31 seconds");
      state.approval = "b".repeat(64);
      const replayed = yield* confirm(services, minted);
      expect(replayed).toEqual(first);
      expect(state.approvals).toEqual([scriptDigest]);
    }),
  );

  it.effect("refuses a Session that has no worktree of its own", () =>
    Effect.gen(function* () {
      const { services, state } = makeNode();
      const minted = yield* preview(services);
      state.worktree = false;
      const refused = yield* Effect.flip(confirm(services, minted));
      expect(refused.code).toBe("configuration_invalid");
      expect(state.approvals).toEqual([]);
    }),
  );
});
