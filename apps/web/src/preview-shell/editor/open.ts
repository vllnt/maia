"use client";

import { useState } from "react";

import { Effect } from "effect";
import type { KeyValueStore } from "effect/persistence";

import {
  readKey,
  removeKey,
  runInBrowser,
  writeKey,
} from "../../browser-store";
import {
  type EditorChoices,
  type EditorOpenAsk,
  type EditorPort,
  useShellSource,
  type WriteOutcome,
} from "../frame";

/**
 * The editor this person picked last, kept in this browser alone: a
 * preference of this viewer on this device, never Node state.
 */
export const LAST_EDITOR_KEY = "maia.editor.last";

/** What an open names besides the Session: one file, at a line, and the editor. */
export type OpenAsk = Omit<EditorOpenAsk, "sessionId">;

/**
 * The ask with its editor: the one named, which this browser then keeps,
 * else the one it picked last, else none (the Node's default).
 */
export const withLastEditor = (ask: EditorOpenAsk) =>
  ask.editorId === undefined
    ? Effect.map(readKey(LAST_EDITOR_KEY), (editorId) =>
        editorId === undefined ? ask : { ...ask, editorId },
      )
    : Effect.as(writeKey(LAST_EDITOR_KEY, ask.editorId), ask);

/** Runs a program against a viewer's store, at once. */
type RunStored = <TValue>(
  program: Effect.Effect<TValue, never, KeyValueStore.KeyValueStore>,
) => TValue;

/**
 * Opens an ask, in the editor picked last when it names none. This Node may
 * lack that editor, or the page may reach another Node: when its
 * open fails, the ask opens once more in the Node's default, and the browser
 * forgets the editor when that works.
 */
export const openRemembering =
  (port: EditorPort, run: RunStored = runInBrowser) =>
  (ask: EditorOpenAsk, settle: (outcome: WriteOutcome) => void) => {
    const asked = run(withLastEditor(ask));
    port.open(asked, (outcome) => {
      if (
        outcome.status === "done" ||
        ask.editorId !== undefined ||
        asked.editorId === undefined
      ) {
        settle(outcome);
        return;
      }
      port.open(ask, (retried) => {
        if (retried.status === "done") run(removeKey(LAST_EDITOR_KEY));
        settle(retried);
      });
    });
  };

/**
 * Open in editor for one Session: the editors the Node lists, read when a
 * picker opens, and what the last open left to say. None where the page
 * cannot open an editor or the route holds no Session.
 */
export const useOpenInEditor = (sessionId: string | undefined) => {
  const port = useShellSource()?.editor;
  const [choices, setChoices] = useState<EditorChoices>();
  const [failure, setFailure] = useState<string>();
  if (port === undefined || sessionId === undefined) return;
  return {
    choices,
    failure,
    load: () => {
      port.list(setChoices);
    },
    open: (ask: OpenAsk = {}) => {
      setFailure(undefined);
      openRemembering(port)({ ...ask, sessionId }, (outcome) => {
        setFailure(outcome.status === "failed" ? outcome.text : undefined);
      });
    },
  };
};

export type OpenInEditor = NonNullable<ReturnType<typeof useOpenInEditor>>;
