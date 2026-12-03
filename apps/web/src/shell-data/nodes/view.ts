import type { NodeEntry } from "../../connection";
import { executorNameOf } from "../../preview-shell/executor-icon";
import type { NodeOption } from "../../preview-shell/node-switch";
import type { Placement } from "../machines";

/** A Node as the switch shows it: no route, so the frame never learns how the host reaches it. */
export const optionOf = ({ key, label, reachable }: NodeEntry): NodeOption => ({
  key,
  label,
  reachable,
});

/**
 * What one Node says of one more Session of each executor: its room while
 * ready, else its reason. It places nothing; the person picks the Node.
 */
export const placementLinesOf = (
  placements: readonly Placement[],
): readonly string[] =>
  placements.map(({ capacity, executor, ready, reason }) => {
    const name = executorNameOf(executor.id);
    if (!ready) return `${name}: ${reason ?? "cannot start here now"}`;
    const running = `${String(capacity.activeSessions)} of ${String(capacity.maximumActiveSessions)} running`;
    return `${name}: can start here (${running})`;
  });

/** The entry a key names among the listed Nodes, the current one included. */
export const entryOfKey = (
  key: string,
  current: NodeEntry,
  listed?: readonly NodeEntry[],
): NodeEntry | undefined =>
  [current, ...(listed ?? [])].find((entry) => entry.key === key);
