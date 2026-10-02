import type { NodeLifecycle } from "@maiaos/client-core/boot";

/** Native builds supervise no local Node; routes mount without a boot gate. */
export const createPlatformNodeLifecycle = (): NodeLifecycle | undefined =>
  undefined;
