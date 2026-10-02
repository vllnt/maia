import assert from "node:assert/strict";
import test from "node:test";

import { Effect, Random } from "effect";

import { IdGenerator, nextCompactId, nextUuid } from "./id-generator.js";

const uuidVersion4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

void test("the default generator draws version 4 UUIDs from Effect Random", () => {
  const ids = Effect.runSync(Effect.all([nextUuid, nextUuid, nextUuid]));
  ids.forEach((id) => {
    assert.match(id, uuidVersion4);
  });
  assert.equal(new Set(ids).size, ids.length);
});

void test("a seeded Random makes the identifiers deterministic", () => {
  const seeded = () =>
    Effect.all([nextUuid, nextCompactId("request")]).pipe(
      Random.withSeed("maia"),
    );
  const first = Effect.runSync(seeded());
  assert.deepEqual(Effect.runSync(seeded()), first);
  assert.match(first[0], uuidVersion4);
  assert.match(
    first[1],
    /^request_[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}$/u,
  );
});

void test("compact identifiers drop the hyphens of the provided generator", () => {
  const id = Effect.runSync(
    nextCompactId("desktop_node_status").pipe(
      Effect.provideService(IdGenerator, {
        uuid: Effect.succeed("01234567-89ab-4cde-8f01-23456789abcd"),
      }),
    ),
  );
  assert.equal(id, "desktop_node_status_0123456789ab4cde8f0123456789abcd");
});
