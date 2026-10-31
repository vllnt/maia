import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { listObservationRecords } from "../../events/index.js";
import { applyMigrations, LATEST_SCHEMA_VERSION } from "../schema/index.js";

import {
  appendFollowUpEventWithMutation,
  commitCommand,
  commitCommandWithReceiptMutation,
  getPersistedCommand,
} from "./journal.js";
import { MAX_SIGNED_SQLITE_INTEGER } from "./sqlite-integer.js";

const recordedAt = "2026-09-04T00:00:00.000Z";
const command = (commandId: string, expectedRevision: bigint) => ({
  actorId: "actor_local",
  aggregateId: "session_one",
  aggregateType: "session",
  commandId,
  eventPayloadJson: "{}",
  eventType: "session.renamed",
  expectedRevision,
  method: "session.update",
  requestDigest: "0".repeat(64),
  resultJson: "{}",
  targetId: "session_one",
  targetType: "session",
});

const databaseFixture = Effect.acquireRelease(
  Effect.sync(() => new DatabaseSync(":memory:")),
  (database) =>
    Effect.sync(() => {
      database.close();
    }),
).pipe(
  Effect.tap((database) =>
    Effect.sync(() => {
      applyMigrations(database, LATEST_SCHEMA_VERSION, recordedAt);
      commitCommand(database, command("command_seed", 0n), recordedAt);
    }),
  ),
);

const positionNextInsert = (database: DatabaseSync, cursor: bigint) => {
  database
    .prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = 'domain_events'")
    .run(cursor - 1n);
};

const expectStoredCursor = (database: DatabaseSync, cursor: bigint) => {
  expect(
    listObservationRecords(database, {
      afterCursor: (cursor - 1n).toString(),
      limit: 1,
    }),
  ).toMatchObject([{ aggregateRevision: "2", eventCursor: cursor.toString() }]);
};

const cursors = [9_007_199_254_740_993n, MAX_SIGNED_SQLITE_INTEGER] as const;

describe("journal insert row-ID precision", () => {
  it.each(cursors)(
    "preserves command, receipt and replay cursor %s",
    (cursor) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const database = yield* databaseFixture;
          yield* Effect.sync(() => {
            positionNextInsert(database, cursor);
            const input = command("command_next", 1n);
            const result = commitCommand(database, input, recordedAt);
            expect(result.eventCursor).toBe(cursor.toString());
            expect(
              getPersistedCommand(database, input.commandId)?.eventCursor,
            ).toBe(cursor.toString());
            expect(commitCommand(database, input, recordedAt)).toMatchObject({
              duplicate: true,
              eventCursor: cursor.toString(),
            });
            expectStoredCursor(database, cursor);
          });
        }).pipe(Effect.scoped),
      ),
  );

  it.each(cursors)("preserves receipt-mutation cursor %s", (cursor) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* databaseFixture;
        yield* Effect.sync(() => {
          positionNextInsert(database, cursor);
          const input = command("command_receipt", 1n);
          const result = commitCommandWithReceiptMutation({
            database,
            input,
            mutateAfterReceipt: () => {
              expectStoredCursor(database, cursor);
            },
            receiptId: "receipt_explicit",
            recordedAt,
          });
          expect(result.eventCursor).toBe(cursor.toString());
          expect(
            getPersistedCommand(database, input.commandId)?.eventCursor,
          ).toBe(cursor.toString());
          expectStoredCursor(database, cursor);
        });
      }).pipe(Effect.scoped),
    ),
  );

  it.each(cursors)("preserves follow-up cursor %s", (cursor) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* databaseFixture;
        yield* Effect.sync(() => {
          positionNextInsert(database, cursor);
          const result = appendFollowUpEventWithMutation({
            database,
            event: {
              aggregateId: "session_one",
              aggregateType: "session",
              commandId: "command_seed",
              eventPayloadJson: "{}",
              eventType: "session.message.sent",
              expectedRevision: 1n,
            },
            mutate: () => {
              expect(
                getPersistedCommand(database, "command_seed")?.eventCursor,
              ).toBe("1");
            },
            recordedAt,
          });
          expect(result).toEqual({
            aggregateRevision: "2",
            eventCursor: cursor.toString(),
          });
          expectStoredCursor(database, cursor);
          expect(
            getPersistedCommand(database, "command_seed")?.eventCursor,
          ).toBe("1");
        });
      }).pipe(Effect.scoped),
    ),
  );
});
