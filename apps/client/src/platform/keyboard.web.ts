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

const onControl = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  target.closest(
    'button, a[href], [role="button"], [role="link"], [role="tab"]',
  ) !== null;

const press = (event: KeyboardEvent): KeyPress => ({
  alt: event.altKey,
  editable: editableTarget(event.target),
  inDialog: inDialog(event.target),
  key: event.key,
  mod: mac ? event.metaKey : event.ctrlKey,
  onControl: onControl(event.target),
  shift: event.shiftKey,
});

/**
 * One window-level listener for the whole client, in the capture phase:
 * React Native Web text inputs stop key events from bubbling, so a bubble
 * listener would miss every key typed in a field. A handled key stops the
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
    window.addEventListener("keydown", listener, true);
    return () => {
      window.removeEventListener("keydown", listener, true);
    };
  },
};
