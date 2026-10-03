/** Calls `dismiss` on each key press until the returned unregister runs. */
type DismissOnKey = (dismiss: () => void) => () => void;

const composing = (event: Event): boolean =>
  "isComposing" in event && event.isComposing === true;

const escapePressed = (event: Event): boolean =>
  "key" in event && event.key === "Escape";

/**
 * Hides content a control shows on hover or focus (WCAG 1.4.13): a pointer
 * resting on a control gets no key events, so one capture listener on
 * `target` hides it on the next key press. An Escape that hid something is
 * marked handled, which the command keyboard skips; any other key, such as
 * a shortcut that opens an overlay, hides it and goes on, so a later Escape
 * reaches that overlay.
 */
export const keyDismissal = (target: EventTarget): DismissOnKey => {
  const dismissals = new Set<() => void>();
  target.addEventListener(
    "keydown",
    (event) => {
      if (dismissals.size === 0 || composing(event)) return;
      if (escapePressed(event)) event.preventDefault();
      [...dismissals].forEach((dismiss) => {
        dismiss();
      });
    },
    true,
  );
  return (dismiss) => {
    dismissals.add(dismiss);
    return () => {
      dismissals.delete(dismiss);
    };
  };
};

/** Without a window there is no key to wait for. */
const ignore = (): undefined => undefined;

/**
 * The window's dismissal. It installs as the client loads, before the
 * command keyboard (`keyboard.web.ts`) subscribes on mount, so its
 * listener runs first.
 */
export const dismissOnKey: DismissOnKey =
  typeof window === "undefined" ? () => ignore : keyDismissal(window);
