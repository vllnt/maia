import type { KeyboardPort, KeyPress } from "../features/cockpit";

const mac = /mac|iphone|ipad/iu.test(navigator.platform);

const element = (target: EventTarget | null): Element | undefined =>
  target instanceof Element ? target : undefined;

const editableTarget = (target?: Element): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement);

const surfaceOf = (target?: Element): KeyPress["surface"] => {
  const surface = target?.closest('[id^="keyboard-surface-"]')?.id;
  if (surface === "keyboard-surface-composer") return "composer";
  return surface === "keyboard-surface-work" ? "work" : undefined;
};

const scrolls = (target?: Element): boolean => {
  if (!(target instanceof HTMLElement) || target === document.body)
    return false;
  const { overflowX, overflowY } = getComputedStyle(target);
  return (
    (/auto|scroll/u.test(overflowY) &&
      target.scrollHeight > target.clientHeight) ||
    (/auto|scroll/u.test(overflowX) && target.scrollWidth > target.clientWidth)
  );
};

const ARROW_OWNERS =
  '[role="tab"], [role="tablist"], [role="radio"], [role="radiogroup"], [role="slider"], [role="listbox"], [role="menu"]';
const CONTROLS =
  'button, a[href], [role="button"], [role="link"], [role="tab"]';

const within = (target: Element | undefined, selector: string): boolean =>
  target?.closest(selector) instanceof Element;

const press = (event: KeyboardEvent): KeyPress => {
  const target = element(event.target);
  const surface = surfaceOf(target);
  return {
    alt: event.altKey,
    editable: editableTarget(target),
    extraModifier: mac ? event.ctrlKey : event.metaKey,
    inDialog:
      surface === undefined &&
      within(target, '[role="dialog"], [aria-modal="true"]'),
    inTerminal: within(target, ".xterm"),
    key: event.key,
    mod: mac ? event.metaKey : event.ctrlKey,
    nowhere: target === undefined || target === document.body,
    onControl: within(target, CONTROLS),
    ownsArrows: within(target, ARROW_OWNERS) || scrolls(target),
    shift: event.shiftKey,
    ...(surface === undefined ? {} : { surface }),
  };
};

/**
 * One window-level listener for the whole client, in the capture phase:
 * React Native Web text inputs stop key events from bubbling, so a bubble
 * listener would miss every key typed in a field. A handled key stops the
 * browser default (for example the address bar on mod+K). It skips a key
 * already handled: `hover-escape` listens first and takes the Escape that
 * hides a tooltip.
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
