/** How far a key moves between a transcript's messages; absent for any other key. */
const stepOf = (key: string): number | undefined => {
  switch (key) {
    case "ArrowDown":
      return 1;
    case "ArrowUp":
      return -1;
    default:
      return undefined;
  }
};

/**
 * Where the arrow keys move between a transcript's messages: up and down by
 * one. Another key, or a step past either end, moves nowhere.
 */
export const stepTo = (
  key: string,
  index: number,
  count: number,
): number | undefined => {
  const step = stepOf(key);
  if (step === undefined) return undefined;
  const next = index + step;
  return next < 0 || next >= count ? undefined : next;
};

/** The attribute on each message's action row, for the arrow keys. */
export const BAR_ATTRIBUTE = "data-message-bar";

/** The first action a row shows; a phone's shut row shows its More button alone. */
const firstShown = (bar: HTMLElement | undefined) =>
  [...(bar?.querySelectorAll<HTMLElement>("button") ?? [])].find(
    (button) => button.getClientRects().length > 0,
  );

/**
 * From one message's action row, moves focus to the first action of the row
 * above or below in the same transcript. The row takes the arrows before its
 * More button does, which would open its menu; the open menu, drawn
 * elsewhere in the page, keeps its own arrows.
 */
export const moveBetweenBars = (event: {
  readonly currentTarget: HTMLElement;
  readonly key: string;
  readonly preventDefault: () => void;
  readonly target: EventTarget;
}) => {
  if (
    !(event.target instanceof Node) ||
    !event.currentTarget.contains(event.target)
  )
    return;
  const log = event.currentTarget.closest('[role="log"]');
  if (log === null || stepOf(event.key) === undefined) return;
  event.preventDefault();
  const bars = [...log.querySelectorAll<HTMLElement>(`[${BAR_ATTRIBUTE}]`)];
  const next = stepTo(
    event.key,
    bars.indexOf(event.currentTarget),
    bars.length,
  );
  if (next === undefined) return;
  firstShown(bars[next])?.focus();
};
