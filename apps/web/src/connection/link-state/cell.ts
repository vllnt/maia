/** A value of the page that React reads through `useSyncExternalStore`. */
export type Watched<TValue> = {
  readonly current: () => TValue;
  readonly subscribe: (listener: () => void) => () => void;
};

/** A watched value the page itself changes. */
export type Cell<TValue> = Watched<TValue> & {
  readonly set: (next: TValue) => void;
};

/**
 * A watched value that tells its listeners at each change; `same` says
 * when a new value changes nothing, so `current` keeps the value React
 * already holds.
 */
export const makeCell = <TValue>(
  initial: TValue,
  same: (left: TValue, right: TValue) => boolean = Object.is,
): Cell<TValue> => {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    current: () => value,
    set: (next: TValue) => {
      if (same(next, value)) return;
      value = next;
      listeners.forEach((listener) => {
        listener();
      });
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};
