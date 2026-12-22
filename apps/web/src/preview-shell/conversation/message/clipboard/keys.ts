const STEPS: ReadonlyMap<string, number> = new Map([
  ["ArrowDown", 1],
  ["ArrowUp", -1],
]);

/**
 * Where the arrow keys move between a transcript's messages: up and down by
 * one. Another key, or a step past either end, moves nowhere.
 */
export const stepTo = (
  key: string,
  index: number,
  count: number,
): number | undefined => {
  const step = STEPS.get(key);
  if (step === undefined) return undefined;
  const next = index + step;
  return next < 0 || next >= count ? undefined : next;
};

/** The attribute on each message's action row, for the arrow keys. */
export const BAR_ATTRIBUTE = "data-message-bar";

/** The first action a row shows; a phone's shut row shows its More button alone. */
const shownActions = (bar: HTMLElement) =>
  [...bar.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")].filter(
    (button) => button.getClientRects().length > 0,
  );

export const focusMessageBar = (region: HTMLElement | null, last = false) => {
  const bars = region?.querySelectorAll<HTMLElement>(`[${BAR_ATTRIBUTE}]`);
  const bar = last ? bars?.item(bars.length - 1) : bars?.item(0);
  if (bar) shownActions(bar)[0]?.focus();
};

const BAR_MOVES = new Map<string, (index: number, count: number) => number>([
  ["ArrowLeft", (index) => index - 1],
  ["ArrowRight", (index) => index + 1],
  ["End", (_, count) => count - 1],
  ["Home", () => 0],
]);

type BarKeyEvent = {
  readonly currentTarget: HTMLElement;
  readonly key: string;
  readonly preventDefault: () => void;
  readonly target: EventTarget;
};

/** Moves within a toolbar or between messages. Portaled menus keep their keys. */
export const moveBetweenBars = (event: BarKeyEvent) => {
  if (
    !(event.target instanceof Node) ||
    !event.currentTarget.contains(event.target)
  )
    return;
  const move = BAR_MOVES.get(event.key);
  if (move !== undefined) {
    event.preventDefault();
    const actions = shownActions(event.currentTarget);
    const index = actions.indexOf(event.target as HTMLButtonElement);
    actions[move(index, actions.length)]?.focus();
    return;
  }
  const log = event.currentTarget.closest('[role="log"]');
  if (log === null || !STEPS.has(event.key)) return;
  event.preventDefault();
  const bars = [...log.querySelectorAll<HTMLElement>(`[${BAR_ATTRIBUTE}]`)];
  const next = stepTo(
    event.key,
    bars.indexOf(event.currentTarget),
    bars.length,
  );
  const bar = next === undefined ? undefined : bars[next];
  if (bar !== undefined) shownActions(bar)[0]?.focus();
};
