import { it } from "@effect/vitest";
import { Clock, Effect, Fiber, Ref, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import {
  bootstrapApplyRequest,
  bootstrapBinding,
  bootstrapInputDigest,
  COMMITTED_COUNTS,
  EMPTY_COUNTS,
  EXPIRES_AT,
  makeBootstrapStore,
  openBootstrapDatabase,
  RECORDED_AT,
  writeCounts,
} from "./testing/bootstrap-database.js";
import { codeOf } from "./testing/bootstrap-service.js";
import { holdWriteLock } from "./testing/lock-holder.js";

const commitInput = {
  binding: bootstrapBinding,
  expiresAt: EXPIRES_AT,
  inputDigest: bootstrapInputDigest,
  previewId: "preview_1",
  verifyAuthority: Effect.void,
};

describe("team workspace database operations", () => {
  it.effect("stamps the commit with the Effect clock", () =>
    Effect.gen(function* () {
      const database = openBootstrapDatabase();
      const store = yield* makeBootstrapStore(database);
      yield* TestClock.setTime(Date.parse(RECORDED_AT));

      yield* store.commit(commitInput);

      expect(
        database
          .prepare("SELECT created_at AS createdAt FROM team_users")
          .get(),
      ).toEqual({ createdAt: RECORDED_AT });
    }),
  );

  it.effect("reports ownership and replays through the same connection", () =>
    Effect.gen(function* () {
      const database = openBootstrapDatabase();
      const store = yield* makeBootstrapStore(database);
      expect(yield* store.ownership).toBe("unowned");
      expect(yield* store.replay(bootstrapApplyRequest)).toBeUndefined();

      const committed = yield* store.commit(commitInput);

      expect(yield* store.ownership).toBe("owned");
      expect(yield* store.replay(bootstrapApplyRequest)).toEqual({
        ...committed,
        delivery: "duplicate",
      });
    }),
  );

  it.effect("serializes racing commits so only one wins", () =>
    Effect.gen(function* () {
      const database = openBootstrapDatabase();
      const store = yield* makeBootstrapStore(database);

      const codes = yield* Effect.all(
        [
          codeOf(store.commit(commitInput)),
          codeOf(
            store.commit({
              ...commitInput,
              binding: { ...bootstrapBinding, commandId: "command_2" },
            }),
          ),
        ],
        { concurrency: "unbounded" },
      );

      expect(codes.toSorted()).toEqual([
        "bootstrap_already_completed",
        "succeeded",
      ]);
      expect(writeCounts(database)).toEqual(COMMITTED_COUNTS);
    }),
  );

  it.effect(
    "keeps typed Node errors and maps database failures to storage_failed",
    () =>
      Effect.gen(function* () {
        const database = openBootstrapDatabase();
        const store = yield* makeBootstrapStore(database);
        database.exec(
          `CREATE TRIGGER injected_failure BEFORE INSERT ON team_workspaces
         BEGIN SELECT RAISE(ABORT, 'injected failure'); END`,
        );

        expect(yield* codeOf(store.commit(commitInput))).toBe("storage_failed");
        expect(writeCounts(database)).toEqual(EMPTY_COUNTS);

        database.exec("DROP TRIGGER injected_failure");
        expect(yield* codeOf(store.commit(commitInput))).toBe("succeeded");
        expect(yield* codeOf(store.commit(commitInput))).toBe(
          "bootstrap_already_completed",
        );
      }),
  );

  it.effect("refuses a commit whose preview expired while it was queued", () =>
    Effect.gen(function* () {
      const database = openBootstrapDatabase();
      const gate = yield* Semaphore.make(1);
      const store = yield* makeBootstrapStore(database, gate);
      yield* gate.take(1);
      const queued = yield* Effect.forkChild(codeOf(store.commit(commitInput)));

      yield* TestClock.setTime(Date.parse(EXPIRES_AT));
      yield* gate.release(1);

      expect(yield* Fiber.join(queued)).toBe("bootstrap_preview_expired");
      expect(writeCounts(database)).toEqual(EMPTY_COUNTS);
    }),
  );

  it.effect(
    "refuses a commit whose preview expired while it waited for the SQLite write lock",
    () =>
      Effect.gen(function* () {
        const { clock, database } = yield* holdWriteLock({
          after: Date.parse(EXPIRES_AT),
          before: Date.parse(RECORDED_AT),
        });
        const store = yield* makeBootstrapStore(database);

        const code = yield* codeOf(store.commit(commitInput)).pipe(
          Effect.provideService(Clock.Clock, clock),
        );

        expect(code).toBe("bootstrap_preview_expired");
        expect(writeCounts(database)).toEqual(EMPTY_COUNTS);
      }),
  );

  it.effect(
    "stamps a commit that waited for the SQLite write lock with the instant it got the lock",
    () =>
      Effect.gen(function* () {
        const acquiredAt = Date.parse(RECORDED_AT) + 1000;
        const { clock, database } = yield* holdWriteLock({
          after: acquiredAt,
          before: Date.parse(RECORDED_AT),
        });
        const store = yield* makeBootstrapStore(database);

        const code = yield* codeOf(store.commit(commitInput)).pipe(
          Effect.provideService(Clock.Clock, clock),
        );

        expect(code).toBe("succeeded");
        expect(
          database
            .prepare("SELECT created_at AS createdAt FROM team_users")
            .get(),
        ).toEqual({ createdAt: new Date(acquiredAt).toISOString() });
      }),
  );

  it.effect("verifies the authority only after the commit is admitted", () =>
    Effect.gen(function* () {
      const database = openBootstrapDatabase();
      const gate = yield* Semaphore.make(1);
      const store = yield* makeBootstrapStore(database, gate);
      const changed = yield* Ref.make(false);
      const verifyAuthority = Ref.get(changed).pipe(
        Effect.flatMap((isChanged) =>
          isChanged
            ? Effect.fail(
                makeNodeRuntimeError(
                  "bootstrap_authority_unavailable",
                  "The profile ownership changed.",
                ),
              )
            : Effect.void,
        ),
      );
      yield* gate.take(1);
      const queued = yield* Effect.forkChild(
        codeOf(store.commit({ ...commitInput, verifyAuthority })),
      );

      yield* Ref.set(changed, true);
      yield* gate.release(1);

      expect(yield* Fiber.join(queued)).toBe("bootstrap_authority_unavailable");
      expect(writeCounts(database)).toEqual(EMPTY_COUNTS);
    }),
  );
});
