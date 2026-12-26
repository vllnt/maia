import { Effect } from "effect";

import type { ObservationCommitSignal } from "../../storage/journal/index.js";

/**
 * A journal that never commits: readers of a fixed fixture page wake at their
 * heartbeat deadline and at no other time.
 */
export const quietObservationCommits: ObservationCommitSignal = {
  awaitAfter: () => Effect.never,
  generation: Effect.succeed(0),
};
