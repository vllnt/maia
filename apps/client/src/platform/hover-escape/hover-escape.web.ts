/** Calls `dismiss` on each Escape until the returned unregister runs. */
type DismissOnEscape = (dismiss: () => void) => () => void;

const escapePressed = (event: Event): boolean =>
  "key" in event &&
  event.key === "Escape" &&
  !("isComposing" in event && event.isComposing === true);

/**
 * Escape for content a control shows on hover or focus (WCAG 1.4.13): a
 * pointer resting on a control gets no key events, so one capture listener
 * on `target` takes Escape while any dismissal waits for it and marks the
 * key handled, which the command keyboard then skips.
 */
export const escapeDismissal = (target: EventTarget): DismissOnEscape => {
  const dismissals = new Set<() => void>();
  target.addEventListener(
    "keydown",
    (event) => {
      if (dismissals.size === 0 || !escapePressed(event)) return;
      event.preventDefault();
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
 * command keyboard subscribes on mount, so its listener runs first.
 */
export const dismissOnEscape: DismissOnEscape =
  typeof window === "undefined" ? () => ignore : escapeDismissal(window);
