import { Effect, type Layer } from "effect";
import type { KeyValueStore } from "effect/persistence";

import {
  browserStoreLayer,
  readKey,
  removeKey,
  writeKey,
} from "../../../browser-store";
import type { DraftStore } from "../../frame";

/*
 * Where unsent text waits while the person is elsewhere. The frame creates one
 * store, keeps it for the life of the page and passes it to every conversation,
 * so a draft survives navigating away and back, and, kept in this browser's
 * storage per conversation, a reload or a crash too.
 */
export type { DraftStore } from "../../frame";

/** Where a conversation's draft sits in the browser's storage. */
const storedKey = (key: string) => `maia.draft:${key}`;

/**
 * A draft store over `layer`, this browser's storage by default. The page's
 * own reads come from memory; each write goes to the storage at once, which
 * the next page load reads. Storage the browser blocks keeps nothing and
 * fails nothing: the drafts then last while the page stays open.
 */
export const createDraftStore = (
  layer: Layer.Layer<KeyValueStore.KeyValueStore> = browserStoreLayer,
): DraftStore => {
  const drafts = new Map<string, string>();
  const run = <TValue>(
    program: Effect.Effect<TValue, never, KeyValueStore.KeyValueStore>,
  ): TValue => Effect.runSync(Effect.provide(program, layer));
  return {
    read: (key) => drafts.get(key) ?? run(readKey(storedKey(key))) ?? "",
    write: (key, value) => {
      drafts.set(key, value);
      run(
        value === ""
          ? removeKey(storedKey(key))
          : writeKey(storedKey(key), value),
      );
    },
  };
};

/**
 * Starts a Project's New Session with `text` in its composer, under the key
 * `subjectOf` gives that conversation, for the person to finish and send.
 */
export const prefillNewSessionDraft = (
  drafts: DraftStore,
  projectId: string,
  text: string,
): void => {
  drafts.write(`new:${projectId}`, text);
};
