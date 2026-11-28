import { Effect, Layer } from "effect";
import { constUndefined } from "effect/Function";
import { KeyValueStore } from "effect/persistence";

/**
 * This browser's own conveniences (a remembered picker choice, a skipped
 * setup step) as Effect's `KeyValueStore` over the origin's local storage.
 * Where the browser blocks storage (a private window, the server render),
 * the store lives in memory: nothing persists, and nothing fails.
 */
export const browserStoreLayer: Layer.Layer<KeyValueStore.KeyValueStore> =
  KeyValueStore.layerStorage(() => globalThis.localStorage).pipe(
    Layer.catchCause(() => KeyValueStore.layerMemory),
  );

/** A stored string, or none when the key is absent or the store refuses. */
export const readKey = (key: string) =>
  Effect.flatMap(Effect.service(KeyValueStore.KeyValueStore), (store) =>
    store.get(key),
  ).pipe(Effect.orElseSucceed(constUndefined));

/** Keeps a string; a store that refuses keeps nothing. */
export const writeKey = (key: string, value: string) =>
  Effect.flatMap(Effect.service(KeyValueStore.KeyValueStore), (store) =>
    store.set(key, value),
  ).pipe(Effect.ignore);

/** Forgets a stored string; a store that refuses keeps it. */
export const removeKey = (key: string) =>
  Effect.flatMap(Effect.service(KeyValueStore.KeyValueStore), (store) =>
    store.remove(key),
  ).pipe(Effect.ignore);

/** Runs a program against this browser's store, at once: the storage is synchronous. */
export const runInBrowser = <TValue>(
  program: Effect.Effect<TValue, never, KeyValueStore.KeyValueStore>,
): TValue => Effect.runSync(Effect.provide(program, browserStoreLayer));
