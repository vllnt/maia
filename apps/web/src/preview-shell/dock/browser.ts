import { Option } from "effect";

import { readKey, runInBrowser, writeKey } from "../../browser-store";

import type { LayoutStorage } from "./storage";

/**
 * The dock's one door to the browser: its storage and the window's key
 * presses. Every other dock module takes these as arguments, so tests and
 * server rendering need no browser.
 */

/** The dock's layout over this browser's store (`src/browser-store`), which keeps nothing on the server or where the browser blocks storage. */
export const browserStorage = (): LayoutStorage => ({
  getItem: (key) =>
    Option.getOrNull(Option.fromNullishOr(runInBrowser(readKey(key)))),
  setItem: (key, value) => {
    runInBrowser(writeKey(key, value));
  },
});

/** Listens to key presses on the window; returns the call that stops listening. */
export const onWindowKeyDown = (listener: (event: KeyboardEvent) => void) => {
  window.addEventListener("keydown", listener);
  return () => {
    window.removeEventListener("keydown", listener);
  };
};

/** The element under a point of the viewport, for a dragged tab's drop target. */
export const elementAt = (x: number, y: number): Element | null =>
  document.elementFromPoint(x, y);

/** Moves focus to the element with `id`, when the page shows it. */
export const focusById = (id: string) => {
  document.querySelector<HTMLElement>(`#${id}`)?.focus();
};

/** Runs `task` after the browser paints the next frame; returns the call that cancels it. */
export const afterPaint = (task: () => void) => {
  const frame = window.requestAnimationFrame(task);
  return () => {
    window.cancelAnimationFrame(frame);
  };
};

/** Calls `listener` with the element's width now and on every resize; returns the call that stops it. */
export const observeWidth = (
  element: Element,
  listener: (width: number) => void,
) => {
  const observer = new ResizeObserver(([entry]) => {
    if (entry !== undefined) listener(entry.contentRect.width);
  });
  observer.observe(element);
  return () => {
    observer.disconnect();
  };
};
