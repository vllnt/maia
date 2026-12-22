import { Clock, Effect, Layer, ManagedRuntime, Result } from "effect";
import type { KeyValueStore } from "effect/persistence";

import { browserStoreLayer } from "../../../browser-store";
import {
  type Change,
  type ClientConfig,
  type CustomizeState,
  decodeProposal,
  discard,
  keep,
  NOTHING_SAVED,
  refuse,
  stage,
  stateOf,
  undo,
  viewOf,
} from "../document";

import {
  phraseBookProposerLayer,
  type ProposeFault,
  Proposer,
} from "./proposer";
import { loadSaved, storeSaved } from "./storage";

/** What the store's programs need: where the document lives, and who answers a request. */
export type CustomizeServices = KeyValueStore.KeyValueStore | Proposer;

export type CustomizeRuntime = ManagedRuntime.ManagedRuntime<
  CustomizeServices,
  never
>;

/** A person's customisation as React subscribes to it, and what a person does to it. */
export type CustomizeStore = {
  readonly current: () => CustomizeState;
  /** Drops the preview. */
  readonly discard: () => void;
  /** Saves the preview and adds it to the history. */
  readonly keep: () => void;
  /** Asks the proposer for the changes a request means, and previews them. */
  readonly propose: (request: string) => void;
  readonly setOpen: (open: boolean) => void;
  /** Previews changes a person made with a control. */
  readonly stage: (changes: readonly Change[]) => void;
  readonly subscribe: (listener: () => void) => () => void;
  /** Restores the document before the last kept change. */
  readonly undo: () => void;
};

const NOT_UNDERSTOOD =
  'I can change the theme (density, corners, font, status colours), the sidebar (order, hidden rows, width) and the Sessions widget. Try "make the sidebar denser" or "add a list of my failed Sessions".';

const wordsOf = (fault: ProposeFault): string =>
  fault._tag === "NotUnderstood" ? NOT_UNDERSTOOD : fault.text;

type Update = (held: CustomizeState) => CustomizeState;

type Cell = Pick<CustomizeStore, "current" | "subscribe"> & {
  readonly put: (update: Update) => void;
};

/** The state and who listens to it; every change goes through `put`. */
const makeCell = (initial: CustomizeState): Cell => {
  const listeners = new Set<() => void>();
  let state = initial;
  return {
    current: () => state,
    put: (update) => {
      state = update(state);
      listeners.forEach((listener) => {
        listener();
      });
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

/** The state after the proposer answered: a preview of sound changes, or why there is none. */
const answered = (
  held: CustomizeState,
  request: string,
  answer: unknown,
): CustomizeState => {
  const proposal = decodeProposal(answer);
  return Result.isFailure(proposal)
    ? refuse(held, `Not applied: ${proposal.failure}`)
    : stage(held, {
        by: "assistant",
        changes: proposal.success.changes,
        request,
      });
};

/** Asks the proposer what a request means, and gives the step that shows its answer. */
const updateFor = (request: string, config: ClientConfig) =>
  Effect.service(Proposer).pipe(
    Effect.flatMap((proposer) => proposer.propose(request, config)),
    Effect.match({
      onFailure:
        (fault): Update =>
        (held) =>
          refuse(held, wordsOf(fault)),
      onSuccess:
        (answer): Update =>
        (held) =>
          answered(held, request, answer),
    }),
  );

/** Asks about the document on screen, then shows the answer. */
const asking = ({ current, put }: Cell, request: string) =>
  updateFor(request, viewOf(current())).pipe(Effect.map(put));

/** Applies a step that changes the saved document, then keeps the result on the device. */
const saving = (
  { current, put }: Cell,
  step: (held: CustomizeState, at: number) => CustomizeState,
) =>
  Clock.currentTimeMillis.pipe(
    Effect.map((at) => {
      put((held) => step(held, at));
      return current().saved;
    }),
    Effect.flatMap(storeSaved),
  );

/**
 * The store of one page. It holds the state; every read, write and request
 * runs as an Effect program in `runtime`, so a test swaps the services and
 * the page keeps its own. The saved document loads once, here: the storage
 * of a browser answers at once.
 */
export const makeCustomizeStore = (
  runtime: CustomizeRuntime,
): CustomizeStore => {
  const cell = makeCell(stateOf(runtime.runSync(loadSaved)));
  const { current, put, subscribe } = cell;
  return {
    current,
    discard: () => {
      put(discard);
    },
    keep: () => {
      runtime.runFork(saving(cell, keep));
    },
    propose: (request) => {
      put((held) => ({ ...held, busy: true }));
      runtime.runFork(asking(cell, request));
    },
    setOpen: (open) => {
      put((held) => ({ ...held, open }));
    },
    stage: (changes) => {
      put((held) => stage(held, { by: "person", changes }));
    },
    subscribe,
    undo: () => {
      runtime.runFork(saving(cell, undo));
    },
  };
};

const stores = new WeakMap<object, CustomizeStore>();

/**
 * The store of a page, made on first use and kept for the page's life, like
 * the page's connection: this browser's storage (memory where the browser
 * blocks it) and the phrase-book proposer.
 */
export const customizeOf = (page: object): CustomizeStore => {
  const held = stores.get(page);
  if (held !== undefined) return held;
  const made = makeCustomizeStore(
    ManagedRuntime.make(
      Layer.mergeAll(browserStoreLayer, phraseBookProposerLayer),
    ),
  );
  stores.set(page, made);
  return made;
};

/** The state a server render and a frame with no window show: the default, nothing saved. */
export const SERVER_STATE: CustomizeState = stateOf(NOTHING_SAVED);
