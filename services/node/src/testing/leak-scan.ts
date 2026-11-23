import { Logger } from "effect";

import type { SessionItemSink } from "../session/stream/index.js";

const replaceMaps = (_key: string, value: unknown): unknown =>
  value instanceof Map ? Object.fromEntries(value) : value;

/**
 * Everything a Session shows the outside while a test runs it: each stream
 * item and each log line. `text()` is the whole of it as one string, so a
 * test can assert that a secret appears nowhere in it.
 */
export const makeLeakScan = () => {
  const seen: unknown[] = [];
  const keep = (value: unknown): void => {
    seen.push(value);
  };
  return {
    count: () => seen.length,
    items: {
      itemCompleted: keep,
      itemDelta: keep,
      itemStarted: keep,
    } satisfies SessionItemSink,
    logs: Logger.layer([
      Logger.make(({ message }) => {
        keep(message);
      }),
    ]),
    text: () => JSON.stringify(seen, replaceMaps),
  };
};
