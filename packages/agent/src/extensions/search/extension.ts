// Provenance: the bounds of an earlier private harness configuration extensions/pi-search/index.ts at
// commit b90808fbd2e51301ab8351367c69c5166c44ead7 (D-069). The source
// replaced Pi's `find` and `grep`; Maia keeps Pi's own tools and bounds
// their input before they run.
import type {
  ExtensionAPI,
  ToolCallEvent,
  ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";

import { resolveSearchLimit } from "./bounds.js";

const boundSearch = (event: ToolCallEvent): ToolCallEventResult | undefined => {
  if (event.toolName !== "find" && event.toolName !== "grep") return undefined;
  const bound = resolveSearchLimit(event.input);
  if (!bound.ok) return { block: true, reason: bound.error };
  event.input.limit = bound.limit;
  return undefined;
};

/**
 * Caps Pi's `find` and `grep` at 80 hits by default and 200 at most, and
 * rejects a raise above 80 that names no path or glob.
 */
export const searchBoundsExtension = (pi: ExtensionAPI): void => {
  pi.on("tool_call", boundSearch);
};
