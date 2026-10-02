import type { HistoryPort } from "./history";

/** The browser history owns forward; the router follows its `popstate`. */
export const platformHistory: HistoryPort = {
  forward: () => {
    globalThis.history.forward();
  },
};
