import type { KeyboardPort, KeyPress } from "../features/cockpit";

const editableTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
};

const mac = /mac|iphone|ipad/iu.test(navigator.platform);

const inDialog = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  target.closest('[role="dialog"], [aria-modal="true"]') !== null;

const press = (event: KeyboardEvent): KeyPress => ({
  alt: event.altKey,
  editable: editableTarget(event.target),
  inDialog: inDialog(event.target),
  key: event.key,
  mod: mac ? event.metaKey : event.ctrlKey,
  shift: event.shiftKey,
});

/**
 * One window-level listener for the whole client. A handled key stops the
 * browser default (for example the address bar on mod+K).
 */
export const platformKeyboard: KeyboardPort = {
  available: true,
  mac,
  subscribe: (handler) => {
    const listener = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented) return;
      if (handler(press(event))) event.preventDefault();
    };
    window.addEventListener("keydown", listener);
    return () => {
      window.removeEventListener("keydown", listener);
    };
  },
};
