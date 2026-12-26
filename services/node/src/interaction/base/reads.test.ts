import { Buffer } from "node:buffer";

import { it } from "@effect/vitest";
import { MAX_INTERACTION_RESULT_BYTES } from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import {
  answerRequest,
  createRequest,
  databaseSnapshot,
  interactionFixture,
  listRequest,
  showRequest,
} from "../../testing/storage/index.js";

it.effect("identifier words never become global selectors", () =>
  Effect.gen(function* () {
    const fixture = yield* interactionFixture;
    yield* fixture.run(createRequest("command_create"));
    const before = yield* databaseSnapshot(fixture.database);
    expect(
      yield* Effect.flip(fixture.run(listRequest({ projectId: "all" }))),
    ).toMatchObject({ code: "resource_not_found" });
    expect(
      yield* Effect.flip(fixture.run(listRequest({ sessionId: "all" }))),
    ).toMatchObject({ code: "resource_not_found" });
    expect(yield* Effect.flip(fixture.run(showRequest("all")))).toMatchObject({
      code: "resource_not_found",
    });
    expect(yield* databaseSnapshot(fixture.database)).toEqual(before);
  }).pipe(Effect.scoped),
);

it.effect(
  "empty and missing-target reads do not initialize cursor state or otherwise write",
  () =>
    Effect.gen(function* () {
      const fixture = yield* interactionFixture;
      const before = yield* databaseSnapshot(fixture.database);
      expect(yield* fixture.run(listRequest())).toMatchObject({ items: [] });
      expect((yield* Effect.flip(fixture.run(showRequest()))).code).toBe(
        "resource_not_found",
      );
      expect(yield* databaseSnapshot(fixture.database)).toEqual(before);
      expect(
        yield* Effect.sync(() =>
          fixture.database
            .prepare(
              "SELECT value FROM storage_metadata WHERE key = 'interaction_cursor_secret_v1'",
            )
            .get(),
        ),
      ).toBeUndefined();
    }).pipe(Effect.scoped),
);

it.effect(
  "pages without duplicate/skip and binds a cursor to actor, scope, filter and collection",
  () =>
    Effect.gen(function* () {
      const fixture = yield* interactionFixture;
      yield* fixture.run(createRequest("command_1"));
      yield* fixture.run(createRequest("command_2"));
      const first = yield* fixture.run(listRequest({ limit: 1 }));
      if (first.method !== "interaction.list" || first.nextCursor === undefined)
        throw new Error("Expected a bounded first page.");
      const input = { afterCursor: first.nextCursor, limit: 1 };
      const before = yield* databaseSnapshot(fixture.database);
      const second = yield* fixture.run(listRequest(input));
      expect(first.items.map((item) => item.interactionId)).toEqual([
        "interaction_1",
      ]);
      expect(second).toMatchObject({
        items: [{ interactionId: "interaction_2" }],
      });
      expect(second).not.toHaveProperty("nextCursor");
      yield* Effect.forEach(
        [
          { ...input, sessionId: "session_02" },
          { ...input, projectId: "project_02", sessionId: "session_03" },
          { ...input, lifecycleStatus: "pending" as const },
          {
            ...input,
            afterCursor: `${first.nextCursor.slice(0, -1)}${first.nextCursor.endsWith("0") ? "1" : "0"}`,
          },
        ],
        (overrides) =>
          Effect.gen(function* () {
            expect(
              (yield* Effect.flip(fixture.run(listRequest(overrides)))).code,
            ).toBe("storage_conflict");
          }),
      );
      expect(
        (yield* Effect.flip(fixture.run(listRequest(input), "actor_other")))
          .code,
      ).toBe("storage_conflict");
      expect(yield* databaseSnapshot(fixture.database)).toEqual(before);
      yield* fixture.run(answerRequest());
      expect((yield* Effect.flip(fixture.run(listRequest(input)))).code).toBe(
        "storage_conflict",
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "rejects an old pagination snapshot when clock-only expiry changes filter membership",
  () =>
    Effect.gen(function* () {
      const fixture = yield* interactionFixture;
      yield* fixture.run(
        createRequest("command_1", { expiresAt: "1970-01-01T00:00:01.000Z" }),
      );
      yield* fixture.run(createRequest("command_2"));
      const first = yield* fixture.run(
        listRequest({ lifecycleStatus: "pending", limit: 1 }),
      );
      if (first.method !== "interaction.list" || first.nextCursor === undefined)
        throw new Error("Expected a cursor.");
      yield* TestClock.adjust("1 second");
      const before = yield* databaseSnapshot(fixture.database);
      expect(
        (yield* Effect.flip(
          fixture.run(
            listRequest({
              afterCursor: first.nextCursor,
              lifecycleStatus: "pending",
              limit: 1,
            }),
          ),
        )).code,
      ).toBe("storage_conflict");
      expect(
        yield* fixture.run(listRequest({ lifecycleStatus: "pending" })),
      ).toMatchObject({ items: [{ interactionId: "interaction_2" }] });
      expect(yield* databaseSnapshot(fixture.database)).toEqual(before);
    }).pipe(Effect.scoped),
);

it.effect(
  "limits encoded bytes as well as row count, preserving the continuation after the last emitted row",
  () =>
    Effect.gen(function* () {
      const fixture = yield* interactionFixture;
      yield* Effect.forEach(
        Array.from({ length: 8 }, (_, index) => index),
        (index) =>
          fixture.run(
            createRequest(`command_${String(index)}`, {
              body: "\n".repeat(4096),
            }),
          ),
      );
      const first = yield* fixture.run(listRequest({ limit: 100 }));
      if (first.method !== "interaction.list" || first.nextCursor === undefined)
        throw new Error("Expected a byte-bounded page.");
      expect(first.items.length).toBeLessThan(8);
      expect(
        Buffer.byteLength(JSON.stringify(first), "utf8"),
      ).toBeLessThanOrEqual(MAX_INTERACTION_RESULT_BYTES);
      const next = yield* fixture.run(
        listRequest({ afterCursor: first.nextCursor, limit: 100 }),
      );
      if (next.method !== "interaction.list")
        throw new Error("Expected an interaction page.");
      const ids = [...first.items, ...next.items].map(
        (item) => item.interactionId,
      );
      expect(ids).toHaveLength(8);
      expect(new Set(ids).size).toBe(8);
      expect(next.nextCursor).toBeUndefined();
      expect(
        Buffer.byteLength(JSON.stringify(next), "utf8"),
      ).toBeLessThanOrEqual(MAX_INTERACTION_RESULT_BYTES);
    }).pipe(Effect.scoped),
);
