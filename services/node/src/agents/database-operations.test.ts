import { it } from "@effect/vitest";
import { Clock, Effect, Semaphore } from "effect";
import { describe, expect } from "vitest";

import { makeSessionTestDatabase } from "../testing/database/index.js";

import { makeAgentsDatabaseOperations } from "./database-operations.js";

const actorId = "actor_local_user";
const instant = Date.parse("2026-10-10T09:00:00.000Z");
const spec = {
  accountableActorId: actorId,
  harness: "claude-code",
  instruction: "Review pull requests.",
  name: "Reviewer",
  placement: "local",
} as const;
const change = { kind: "create", projectId: "project_01", spec } as const;

/** A clock that always answers `instant` and calls `onRead` on every sample. */
const probeClock = (onRead: () => void): Clock.Clock => {
  const read = (): number => {
    onRead();
    return instant;
  };
  return {
    currentTimeMillis: Effect.sync(read),
    currentTimeMillisUnsafe: read,
    currentTimeNanos: Effect.sync(() => BigInt(read()) * 1_000_000n),
    currentTimeNanosUnsafe: () => BigInt(read()) * 1_000_000n,
    monotonicTimeNanos: Effect.succeed(0n),
    monotonicTimeNanosUnsafe: () => 0n,
    sleep: () => Effect.void,
  };
};

describe("Agents database operations", () => {
  it.effect(
    "reads the clock after the write lock is held, so a wait for the lock cannot age a proof",
    () =>
      Effect.gen(function* () {
        const database = makeSessionTestDatabase();
        const operations = makeAgentsDatabaseOperations(
          database,
          yield* Semaphore.make(1),
        );
        const inTransaction: boolean[] = [];
        const probe = probeClock(() => {
          inTransaction.push(database.isTransaction);
        });
        const preview = yield* operations
          .executeAgentsRequest(actorId, {
            method: "agents.change.preview",
            parameters: { change, commandId: "command_agent_1" },
          })
          .pipe(Effect.provideService(Clock.Clock, probe));
        if (preview.method !== "agents.change.preview")
          throw new Error("preview");
        yield* operations
          .executeAgentsRequest(actorId, {
            method: "agents.change.confirm",
            parameters: {
              change,
              commandId: preview.commandId,
              inputDigest: preview.inputDigest,
              proof: preview.proof,
            },
          })
          .pipe(Effect.provideService(Clock.Clock, probe));

        expect(inTransaction).toEqual([true, true]);
      }),
  );
});
