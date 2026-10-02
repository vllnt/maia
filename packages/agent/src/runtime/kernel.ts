import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

import { makeGoalExtension } from "../extensions/goal/index.js";
import { processExtension } from "../extensions/process/index.js";
import { safetyExtension } from "../extensions/safety/index.js";
import { searchBoundsExtension } from "../extensions/search/index.js";
import { makeTasksExtension } from "../extensions/tasks/index.js";

/** The Session the kernel serves. */
export type KernelSession = {
  readonly durableSessionId?: string;
};

/**
 * The reviewed extensions every Maia agent session loads, in load order,
 * with Session-local state under `stateRoot`. The D-067 tests pin the
 * resulting extension, tool and command lists.
 */
export const kernelExtensionFactories = (
  stateRoot: string,
  session: KernelSession,
): readonly ExtensionFactory[] => {
  return [
    safetyExtension,
    makeTasksExtension(stateRoot, session.durableSessionId),
    makeGoalExtension(stateRoot, session.durableSessionId),
    processExtension,
    searchBoundsExtension,
  ];
};
