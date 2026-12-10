"use client";

import { useSyncExternalStore } from "react";

import { readKey, runInBrowser, writeKey } from "./browser-store";

const KEY = "maia.shell.meters.visible";
type Visibility = "off" | "on";
const listeners = new Set<() => void>();
// Keep the choice for this window even when the browser refuses persistence.
const transient = new WeakMap<Window, Visibility>();

const stored = (): Visibility =>
  runInBrowser(readKey(KEY)) === "off" ? "off" : "on";
const snapshot = () => transient.get(window) ?? stored();
const notify = () => {
  listeners.forEach((listener) => {
    listener();
  });
};
const changed = (event: StorageEvent) => {
  if (event.key === KEY || event.key === null) {
    transient.delete(window);
    notify();
  }
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  window.addEventListener("storage", changed);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", changed);
  };
};

export const setMeterVisibility = (next: Visibility) => {
  runInBrowser(writeKey(KEY, next));
  if (stored() === next) transient.delete(window);
  else transient.set(window, next);
  notify();
};

export const useMeterVisibility = () =>
  useSyncExternalStore<"unknown" | Visibility>(
    subscribe,
    snapshot,
    () => "unknown",
  );
