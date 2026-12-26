import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import {
  decodePersistedSessionCreation,
  decodePersistedSessionStart,
} from "./index.js";

/** A stored command result whose JSON no longer decodes. */
const corrupt = {
  actorId: "actor_local_user",
  aggregateRevision: "1",
  createdAt: "2026-08-10T08:00:00.000Z",
  duplicate: true,
  eventCursor: "1",
  method: "session.create",
  receiptId: "receipt_1",
  resultJson: "{",
  targetId: "session_1",
  targetType: "session",
};

describe("a persisted Session command result", () => {
  it.effect("fails closed when its stored creation result is corrupt", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        decodePersistedSessionCreation("command_1", corrupt),
      );
      expect(failure).toMatchObject({ code: "storage_corrupt" });
    }),
  );

  it.effect("fails closed when its stored start result is corrupt", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        decodePersistedSessionStart("command_1", corrupt),
      );
      expect(failure).toMatchObject({ code: "storage_corrupt" });
    }),
  );
});
