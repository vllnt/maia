import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { describe, expect } from "vitest";

import { makePreviewProofs } from "../../session/preview-proof/index.js";
import { makeSessionTestDatabase } from "../../testing/database.js";

import { makeShipDatabaseOperations } from "./database-operations.js";

const IDENTITY = {
  actorId: "actor_local_user",
  commandId: "command_ship",
  method: "session.git.ship.confirm",
  requestDigest: "a".repeat(64),
} as const;

describe("ship and merge receipts in the Node's store", () => {
  it.effect(
    "journals a receipt once, finds it for a retry and reads no title for an unknown Session",
    () =>
      Effect.gen(function* () {
        const { ship } = makeShipDatabaseOperations({
          database: makeSessionTestDatabase(),
          previewProofs: makePreviewProofs(),
          semaphore: yield* Semaphore.make(1),
        });
        expect(yield* ship.findReceipt(IDENTITY)).toBeUndefined();
        const stored = yield* ship.record({
          ...IDENTITY,
          aggregateType: "session-ship",
          eventPayloadJson: "{}",
          eventType: "pr.shipped",
          resultJson: JSON.stringify({ number: 7 }),
          targetId: "session_01",
          targetType: "session",
        });
        expect(stored.duplicate).toBe(false);
        expect(yield* ship.findReceipt(IDENTITY)).toEqual({
          ...stored,
          duplicate: true,
        });
        expect(
          yield* ship.findReceipt({ ...IDENTITY, commandId: "command_other" }),
        ).toBeUndefined();
        expect(yield* ship.sessionTitle("session_missing")).toBeUndefined();
      }),
  );

  it.effect(
    "claims a command once, refuses it while it runs, reads it back after and refuses other input",
    () =>
      Effect.gen(function* () {
        const { ship } = makeShipDatabaseOperations({
          database: makeSessionTestDatabase(),
          previewProofs: makePreviewProofs(),
          semaphore: yield* Semaphore.make(1),
        });
        const claim = {
          identity: IDENTITY,
          targetId: "session_01",
          targetJson: '{"base":"main"}',
          targetType: "session",
        };
        expect(yield* ship.findClaim(IDENTITY)).toBeUndefined();
        const first = yield* Effect.scoped(
          Effect.gen(function* () {
            const held = yield* ship.claim(claim);
            const busy = yield* Effect.flip(Effect.scoped(ship.claim(claim)));
            expect(busy.message).toContain("running");
            return held;
          }),
        );
        expect(first).toEqual({ retry: false, targetJson: '{"base":"main"}' });
        expect(
          yield* Effect.scoped(
            ship.claim({ ...claim, targetJson: '{"base":"release"}' }),
          ),
        ).toEqual({ retry: true, targetJson: '{"base":"main"}' });
        expect(yield* ship.findClaim(IDENTITY)).toBe('{"base":"main"}');
        const other = yield* Effect.flip(
          Effect.scoped(
            ship.claim({
              ...claim,
              identity: { ...IDENTITY, requestDigest: "b".repeat(64) },
            }),
          ),
        );
        expect(other.code).toBe("storage_conflict");
        expect(yield* ship.findReceipt(IDENTITY)).toBeUndefined();
      }),
  );
});
