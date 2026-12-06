import { readKey, runInBrowser, writeKey } from "../../browser-store";

/**
 * The frame's one door to the browser: remembered layouts, the window's
 * width and key presses, and the platform. Every other frame module takes
 * what these return, so tests and server rendering need no browser. Each
 * read fails soft: a private window or blocked storage gives the defaults.
 */

/** A remembered string from this browser's store (`src/browser-store`), or `undefined` when it holds none. */
export const readStored = (key: string): string | undefined =>
  runInBrowser(readKey(key));

/** Remembers a string in this browser's store; a blocked storage keeps nothing. */
export const writeStored = (key: string, value: string) => {
  runInBrowser(writeKey(key, value));
};

/** The window's width in CSS px; the desktop width on the server. */
export const viewportWidth = () =>
  typeof window === "undefined" ? 1440 : window.innerWidth;

/** Calls `listener` on every window resize; returns the call that stops it. */
export const onViewportChange = (listener: () => void) => {
  window.addEventListener("resize", listener);
  return () => {
    window.removeEventListener("resize", listener);
  };
};

/**
 * Calls `listener` in the frame after each change of `element`'s size;
 * returns the call that stops it. The resizable group refits its panes in
 * that frame too, from its own observer made before this one, so the
 * listener runs after the refit. Nothing listens where the browser has no
 * `ResizeObserver`.
 */
export const onSizeSettled = (element: Element, listener: () => void) => {
  const frame = { id: 0 };
  const observer =
    typeof ResizeObserver === "undefined"
      ? undefined
      : new ResizeObserver(() => {
          cancelAnimationFrame(frame.id);
          frame.id = requestAnimationFrame(listener);
        });
  observer?.observe(element);
  return () => {
    cancelAnimationFrame(frame.id);
    observer?.disconnect();
  };
};

/**
 * Listens to key presses on the window twice: `first` before any element
 * sees them (the capture phase), `last` after the page had its turn.
 * Returns the call that stops both.
 */
export const onWindowKeys = (
  first: (event: KeyboardEvent) => void,
  last: (event: KeyboardEvent) => void,
) => {
  window.addEventListener("keydown", first, { capture: true });
  window.addEventListener("keydown", last);
  return () => {
    window.removeEventListener("keydown", first, { capture: true });
    window.removeEventListener("keydown", last);
  };
};

/** Listens to key presses on the window; returns the call that stops listening. */
export const onWindowKeyDown = (listener: (event: KeyboardEvent) => void) => {
  window.addEventListener("keydown", listener);
  return () => {
    window.removeEventListener("keydown", listener);
  };
};

/**
 * Replaces the address bar's URL in place, with no server round trip: Next
 * keeps `useSearchParams` in step with it. A tab pick takes effect at once,
 * so a late navigation can never pull the dock back to an older tab.
 */
export const replaceUrl = (href: string) => {
  globalThis.history.replaceState(undefined, "", href);
};

/** Whether the page runs in the Maia Desktop app (Tauri), which hands Mod+N to the page. */
export const isDesktopApp = () => "__TAURI_INTERNALS__" in globalThis;

const MAC = /mac|iphone|ipad|ipod/iu;

/** Whether the person's platform calls the command key ⌘. */
export const isMacPlatform = () =>
  typeof navigator !== "undefined" && MAC.test(navigator.userAgent);

/** Whether a key press starts in a field that takes text. */
export const isTextField = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName));
