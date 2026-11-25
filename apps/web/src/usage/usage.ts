import type { ConnectionUsageShowResult } from "@maiaos/sdk";
import { Clock, Effect } from "effect";

import { readNode } from "../connection";

/** The largest page the Node serves for a list. */
const PAGE_SIZE = 100;

/** The number of accounts read in parallel. */
const AT_ONCE = 4;

/** The Node's answers to `connection.usage.show`, one per account, and the instant of the read. */
export type UsageReading = {
  /** The clock at the read, in milliseconds. */
  readonly readAt: number;
  readonly results: readonly ConnectionUsageShowResult[];
};

/**
 * The usage of each account the Node lists. `connection.usage.show` takes a
 * Connection id, so one `connection.list` read names the accounts; every
 * number on the page comes from the `connection.usage.show` answers. A
 * gateway is not asked: the Node refuses it, because a gateway keeps its own
 * quotas. The read never sets `refresh`, so the Node answers from its last
 * snapshot and no poll reaches a vendor. One refused or failed request fails
 * the whole read, so the page never shows some accounts as the whole picture.
 */
export const readUsage = Effect.gen(function* () {
  const { items } = yield* readNode((client, options) =>
    client.listConnections({ limit: PAGE_SIZE }, options),
  );
  const results = yield* Effect.forEach(
    items.filter(({ executor }) => executor !== "gateway"),
    ({ connectionId }) =>
      readNode((client, options) =>
        client.showConnectionUsage({ connectionId }, options),
      ),
    { concurrency: AT_ONCE },
  );
  const readAt = yield* Clock.currentTimeMillis;
  return { readAt, results } satisfies UsageReading;
});
