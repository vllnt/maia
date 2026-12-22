import { Effect, Option, Schema } from "effect";
import type { KeyValueStore } from "effect/persistence";

import { readKey, writeKey } from "../../../browser-store";
import {
  NOTHING_SAVED,
  problemsOf,
  type Saved,
  savedSchema,
} from "../document";

/**
 * A person's document on this device, through Effect's `KeyValueStore`. It
 * is the fallback until the Node keeps one document per person (gap C1):
 * these two programs then read and write the Node first and this store
 * second, and nothing above them changes.
 */

/** The key the document sits under; the version is the document's own. */
export const STORAGE_KEY = "maia.customize.v1";

const savedText = Schema.fromJsonString(savedSchema);
const decode = Schema.decodeUnknownOption(savedText, {
  onExcessProperty: "error",
});
const encode = Schema.encodeSync(savedText);

/** Stored text as a saved document; junk, an older shape or an unsound document gives none. */
export const savedFrom = (text: string | undefined): Saved =>
  Option.match(text === undefined ? Option.none() : decode(text), {
    onNone: () => NOTHING_SAVED,
    onSome: (saved) =>
      problemsOf(saved.config).length === 0 ? saved : NOTHING_SAVED,
  });

/** The saved document of this device, or the default when the store holds none it can read. */
export const loadSaved: Effect.Effect<
  Saved,
  never,
  KeyValueStore.KeyValueStore
> = Effect.map(readKey(STORAGE_KEY), savedFrom);

/** Keeps the document on this device; a store that refuses keeps it for this visit alone. */
export const storeSaved = (
  saved: Saved,
): Effect.Effect<void, never, KeyValueStore.KeyValueStore> =>
  writeKey(STORAGE_KEY, encode(saved));
