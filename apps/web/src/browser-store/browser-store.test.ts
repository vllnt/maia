import { Effect } from "effect";
import { KeyValueStore } from "effect/persistence";
import { describe, expect, it } from "vitest";

import { readKey, writeKey } from "./browser-store";

const inMemory = <TValue>(
  program: Effect.Effect<TValue, never, KeyValueStore.KeyValueStore>,
) => Effect.runSync(Effect.provide(program, KeyValueStore.layerMemory));

describe("the browser store", () => {
  it("reads back what it kept, and none for an absent key", () => {
    expect(inMemory(Effect.andThen(writeKey("k", "v"), readKey("k")))).toBe(
      "v",
    );
    expect(inMemory(readKey("absent"))).toBeUndefined();
  });
});
