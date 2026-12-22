"use client";

import { useSyncExternalStore } from "react";

import {
  type Change,
  type ClientConfig,
  type CustomizeState,
  viewOf,
} from "../document";

import { customizeOf, type CustomizeStore, SERVER_STATE } from "./store";

const leave = () => {
  // A page keeps one store for its whole life: there is nothing to follow.
};
const stay = () => leave;
const pageStore = (): CustomizeStore => customizeOf(window);
const noStore = (): undefined => undefined;
const serverState = (): CustomizeState => SERVER_STATE;

/** What a component reads of a person's customisation, and the store it calls from its handlers. */
export type Customize = {
  /** The document the shell draws now: the preview while one shows, else the saved one. */
  readonly config: ClientConfig;
  readonly state: CustomizeState;
  /** Absent in a server render, which shows the default and changes nothing. */
  readonly store?: CustomizeStore;
};

/**
 * A person's customisation, from the page's one store. The server render
 * and the hydration pass read the default; the first client render reads
 * what this device kept.
 */
export const useCustomize = (): Customize => {
  const store = useSyncExternalStore(stay, pageStore, noStore);
  const state = useSyncExternalStore(
    store?.subscribe ?? stay,
    store?.current ?? serverState,
    serverState,
  );
  return {
    config: viewOf(state),
    state,
    ...(store === undefined ? {} : { store }),
  };
};

/** Opens the Customise panel over the page: what the launcher's entry does. */
export const openCustomise = (): void => {
  if (typeof window !== "undefined") customizeOf(window).setOpen(true);
};

/**
 * Previews changes a control outside the Customise panel made. The person
 * keeps or discards them on the preview bar, like every other change.
 */
export const stageChanges = (changes: readonly Change[]): void => {
  if (typeof window !== "undefined") customizeOf(window).stage(changes);
};
