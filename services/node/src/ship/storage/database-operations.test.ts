import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { describe, expect } from "vitest";

import { makePreviewProofs } from "../../session/preview-proof/index.js";
import { makeSessionTestDatabase } from "../../testing/database/index.js";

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
    "holds a command for one confirmation at a time, until its scope closes",
    () =>
      Effect.gen(function* () {
        const { ship } = makeShipDatabaseOperations({
          database: makeSessionTestDatabase(),
          previewProofs: makePreviewProofs(),
          semaphore: yield* Semaphore.make(1),
        });
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* ship.hold("command_ship");
            const busy = yield* Effect.flip(
              Effect.scoped(ship.hold("command_ship")),
            );
            expect(busy).toMatchObject({
              code: "storage_conflict",
              retryable: true,
            });
            yield* Effect.scoped(ship.hold("command_other"));
          }),
        );
        yield* Effect.scoped(ship.hold("command_ship"));
      }),
  );

  it.effect(
    "keeps a claim apart from the receipts, refuses other input, and drops it on release or receipt",
    () =>
      Effect.gen(function* () {
        const database = makeSessionTestDatabase();
        const { ship } = makeShipDatabaseOperations({
          database,
          previewProofs: makePreviewProofs(),
          semaphore: yield* Semaphore.make(1),
        });
        const claim = {
          identity: IDENTITY,
          inputJson: '{"title":"Fix"}',
          targetJson: '{"base":"main"}',
        };
        expect(yield* ship.findClaim("command_ship")).toBeUndefined();
        yield* ship.claim(claim);
        yield* ship.claim({ ...claim, targetJson: '{"base":"release"}' });
        expect(yield* ship.findClaim("command_ship")).toEqual(claim);
        const other = yield* Effect.flip(
          ship.claim({
            ...claim,
            identity: { ...IDENTITY, requestDigest: "b".repeat(64) },
          }),
        );
        expect(other.message).toContain("different input");
        expect(
          database.prepare("SELECT count(*) AS n FROM command_receipts").get(),
        ).toEqual({ n: 0 });
        yield* ship.release("command_ship");
        expect(yield* ship.findClaim("command_ship")).toBeUndefined();
        yield* ship.claim(claim);
        yield* ship.record({
          ...IDENTITY,
          aggregateType: "session-ship",
          eventPayloadJson: "{}",
          eventType: "pr.shipped",
          resultJson: "{}",
          targetId: "session_01",
          targetType: "session",
        });
        expect(yield* ship.findClaim("command_ship")).toBeUndefined();
        const finished = yield* Effect.flip(ship.claim(claim));
        expect(finished.retryable).toBe(true);
      }),
  );

  it.effect(
    "journals no receipt when its claim cannot be dropped in the same transaction",
    () =>
      Effect.gen(function* () {
        const database = makeSessionTestDatabase();
        const { ship } = makeShipDatabaseOperations({
          database,
          previewProofs: makePreviewProofs(),
          semaphore: yield* Semaphore.make(1),
        });
        yield* ship.claim({
          identity: IDENTITY,
          inputJson: "{}",
          targetJson: "{}",
        });
        database.exec(
          `CREATE TEMP TRIGGER keep_claim BEFORE DELETE ON ship_claims
           BEGIN SELECT RAISE(ABORT, 'claim kept'); END`,
        );
        yield* Effect.flip(
          ship.record({
            ...IDENTITY,
            aggregateType: "session-ship",
            eventPayloadJson: "{}",
            eventType: "pr.shipped",
            resultJson: "{}",
            targetId: "session_01",
            targetType: "session",
          }),
        );
        expect(
          database.prepare("SELECT count(*) AS n FROM command_receipts").get(),
        ).toEqual({ n: 0 });
        expect(yield* ship.findReceipt(IDENTITY)).toBeUndefined();
      }),
  );
});
