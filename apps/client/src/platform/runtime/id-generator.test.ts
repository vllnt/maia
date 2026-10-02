import assert from "node:assert/strict";
import test from "node:test";

import { Effect, Random } from "effect";

import { IdGenerator, nextCompactId, nextUuid } from "./id-generator.ts";

const uuidVersion4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

void test("renderer identifiers are version 4 UUIDs drawn from Effect Random", () => {
  const ids = Effect.runSync(Effect.all([nextUuid, nextUuid, nextUuid]));
  ids.forEach((id) => {
    assert.match(id, uuidVersion4);
  });
  assert.equal(new Set(ids).size, ids.length);
});

void test("a seeded Random or a provided generator makes them deterministic", () => {
  const seeded = () =>
    Effect.all([nextUuid, nextCompactId("renderer")]).pipe(
      Random.withSeed("maia"),
    );
  assert.deepEqual(Effect.runSync(seeded()), Effect.runSync(seeded()));
  assert.equal(
    Effect.runSync(
      nextCompactId("workspace_select").pipe(
        Effect.provideService(IdGenerator, {
          uuid: Effect.succeed("01234567-89ab-4cde-8f01-23456789abcd"),
        }),
      ),
    ),
    "workspace_select_0123456789ab4cde8f0123456789abcd",
  );
});
