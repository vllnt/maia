import type { NodeView } from "@maiaos/client-core/node-registry";

import type { BadgeTone } from "../../../ui/atoms";

const HEALTH: Readonly<
  Record<
    NodeView["health"],
    { readonly label: string; readonly tone: BadgeTone }
  >
> = {
  connecting: { label: "Connecting…", tone: "neutral" },
  ready: { label: "Connected", tone: "positive" },
  stale: { label: "Not seen lately", tone: "warning" },
  unreachable: { label: "Unreachable", tone: "danger" },
};

/**
 * A Node's health as one word, from the client's own exchanges with it: the
 * cockpit records each answer and each failure, so a dead Node reads
 * Unreachable rather than a status read earlier.
 */
export const nodeHealth = (
  health: NodeView["health"],
): { readonly label: string; readonly tone: BadgeTone } => HEALTH[health];
