/** Moves through the navigation history the router does not expose. */
export type HistoryPort = {
  readonly forward: () => void;
};

const ignore = (): undefined => undefined;

/** Native stacks have no forward history; the key does nothing there. */
export const platformHistory: HistoryPort = { forward: ignore };
