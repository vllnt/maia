import type { NodeLifecycle } from "@maiaos/client-core/boot";
import type { Effect } from "effect";

/** Native builds supervise no local Node; routes mount without a boot gate. */
export const createPlatformNodeLifecycle = (): NodeLifecycle | undefined =>
  undefined;

/** Native builds are not followed by a self-update follower. */
export const createPlatformReadySignal = (): Effect.Effect<void> | undefined =>
  undefined;
