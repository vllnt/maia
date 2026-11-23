import { useSyncExternalStore } from "react";

import { Effect } from "effect";

import { launchEffect } from "../host/index.js";

/** The screens of the shell, in the order the navigation lists them. */
export const SCREENS = [
  { id: "agents", label: "Agents" },
  { id: "routines", label: "Routines" },
  { id: "interactions", label: "Interactions" },
] as const;

/** The identifier of a screen: what the `screen` query parameter names. */
export type ScreenId = (typeof SCREENS)[number]["id"];

const DEFAULT_SCREEN: ScreenId = "agents";

/**
 * The screen a query string names, from its `screen` parameter. An absent or
 * unknown value names the default screen, so a copied address never fails.
 */
export const screenOf = (search: string): ScreenId => {
  const requested = new URLSearchParams(search).get("screen");
  return SCREENS.find(({ id }) => id === requested)?.id ?? DEFAULT_SCREEN;
};

const subscribe = (notify: () => void) => {
  window.addEventListener("popstate", notify);
  return () => {
    window.removeEventListener("popstate", notify);
  };
};

const current = (): ScreenId => screenOf(window.location.search);

const initial = (): ScreenId => DEFAULT_SCREEN;

/** Adds a history entry for the screen and tells every subscriber, as the back button does. */
const go = (screen: ScreenId) =>
  Effect.sync(() => {
    window.history.pushState(undefined, "", `?screen=${screen}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
  });

/**
 * The screen the address names, kept in the query string so the browser's back
 * and forward buttons and a copied address work. It holds no state of its own.
 */
export const useScreen = () => ({
  navigate: (screen: ScreenId) => {
    launchEffect(go(screen));
  },
  screen: useSyncExternalStore(subscribe, current, initial),
});
