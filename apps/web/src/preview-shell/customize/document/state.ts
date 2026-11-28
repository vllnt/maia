import { Result, Schema } from "effect";

import { applyChanges, type Change, changeSchema } from "./changes";
import {
  type ClientConfig,
  clientConfigSchema,
  DEFAULT_CONFIG,
} from "./schema";

/**
 * Where a person's customisation stands: the saved document with its
 * history, and at most one draft on screen as a preview. Every step here is
 * a plain function of the state, so the rules (nothing saves without a
 * preview, a refusal changes nothing, undo restores the document before) are
 * tested without a browser.
 */

const authorSchema = Schema.Literals(["person", "assistant"]);
export type Author = typeof authorSchema.Type;

/** One kept change: who made it, what changed, and the document before it, which undo restores. */
export const historyEntrySchema = Schema.Struct({
  at: Schema.Number,
  before: clientConfigSchema,
  by: authorSchema,
  changes: Schema.Array(changeSchema),
  request: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
});
export type HistoryEntry = typeof historyEntrySchema.Type;

/** The most kept changes the history holds; older ones drop. */
export const MAX_HISTORY = 30;

export const savedSchema = Schema.Struct({
  config: clientConfigSchema,
  history: Schema.Array(historyEntrySchema),
});
export type Saved = typeof savedSchema.Type;

export const NOTHING_SAVED: Saved = { config: DEFAULT_CONFIG, history: [] };

/** Changes on screen but not kept: the document they give, and what they are. */
export type Draft = {
  readonly by: Author;
  readonly changes: readonly Change[];
  readonly config: ClientConfig;
  /** The person's words, when the changes answer a request. */
  readonly request?: string;
};

export type CustomizeState = {
  /** A request is with the proposer. */
  readonly busy: boolean;
  readonly draft?: Draft;
  /** The Customise sheet shows (opened from the launcher). */
  readonly open: boolean;
  /** Why the last request or change was not applied; nothing changed. */
  readonly refusal?: string;
  readonly saved: Saved;
};

export const stateOf = (saved: Saved): CustomizeState => ({
  busy: false,
  open: false,
  saved,
});

/** The document the shell draws: the draft while one previews, else the saved one. */
export const viewOf = ({ draft, saved }: CustomizeState): ClientConfig =>
  draft?.config ?? saved.config;

/** The state with its preview and its refusal replaced; absent means none. */
const withPreview = (
  { open, saved }: CustomizeState,
  draft?: Draft,
  refusal?: string,
): CustomizeState => ({
  busy: false,
  open,
  saved,
  ...(draft === undefined ? {} : { draft }),
  ...(refusal === undefined ? {} : { refusal }),
});

export type Staged = {
  readonly by: Author;
  readonly changes: readonly Change[];
  readonly request?: string;
};

/**
 * Puts changes on screen as a preview, on top of a draft already there. The
 * state refuses whole a change the document cannot take: it keeps what it
 * showed, and says why. Changes that leave the document as saved clear the
 * draft, since there is nothing to keep.
 */
export const stage = (
  state: CustomizeState,
  { by, changes, request }: Staged,
): CustomizeState => {
  const held = state.draft;
  const applied = applyChanges(viewOf(state), changes);
  if (Result.isFailure(applied))
    return withPreview(state, held, applied.failure);
  if (JSON.stringify(applied.success) === JSON.stringify(state.saved.config))
    return withPreview(state);
  const asked = request ?? held?.request;
  return withPreview(state, {
    by: held?.by === "assistant" ? "assistant" : by,
    changes: [...(held?.changes ?? []), ...changes],
    config: applied.success,
    ...(asked === undefined ? {} : { request: asked }),
  });
};

/** A request that gave no proposal: nothing changes, and the reason shows. */
export const refuse = (
  state: CustomizeState,
  refusal: string,
): CustomizeState => withPreview(state, state.draft, refusal);

/** Drops the preview; the saved document shows again. */
export const discard = (state: CustomizeState): CustomizeState =>
  withPreview(state);

/** Saves the preview as the document, with a history entry that undo restores from. */
export const keep = (state: CustomizeState, at: number): CustomizeState => {
  const { draft, saved } = state;
  if (draft === undefined) return state;
  const entry: HistoryEntry = {
    at,
    before: saved.config,
    by: draft.by,
    changes: draft.changes,
    ...(draft.request === undefined ? {} : { request: draft.request }),
  };
  return {
    ...discard(state),
    saved: {
      config: draft.config,
      history: [...saved.history, entry].slice(-MAX_HISTORY),
    },
  };
};

/** Restores the document before the last kept change, and drops a preview on screen first. */
export const undo = (state: CustomizeState): CustomizeState => {
  const last = state.saved.history.at(-1);
  if (last === undefined) return state;
  return {
    ...discard(state),
    saved: { config: last.before, history: state.saved.history.slice(0, -1) },
  };
};
