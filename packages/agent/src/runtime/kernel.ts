import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

import { makeGoalExtension } from "../extensions/goal/index.js";
import { processExtension } from "../extensions/process/index.js";
import { safetyExtension } from "../extensions/safety/index.js";
import { searchBoundsExtension } from "../extensions/search/index.js";
import { makeTasksExtension } from "../extensions/tasks/index.js";
import { titleExtension } from "../extensions/title/index.js";

/** The Session the kernel serves and the surface it serves it on. */
export type KernelSession = {
  readonly durableSessionId?: string;
  /**
   * The standalone `maia agent` adds the `/goal` and `/tasks` commands, the
   * goal and task prompt sections and session naming. A managed worker
   * leaves commands, context and Session metadata to Maia Node.
   */
  readonly standalone?: boolean;
};

/**
 * Pi settings the kernel adds. The standalone `maia agent` also enables Pi's
 * `find` and `grep`, which the search bounds cap, as pi-search did; a managed
 * worker keeps Pi's default tools until the Node grants more.
 */
export const kernelSettings = (session: KernelSession) =>
  session.standalone === true ? { defaultTools: ["+find", "+grep"] } : {};

/**
 * The reviewed extensions every Maia agent session loads, in load order,
 * with Session-local state under `stateRoot`. The D-067 tests pin the
 * resulting extension, tool and command lists.
 */
export const kernelExtensionFactories = (
  stateRoot: string,
  session: KernelSession,
): readonly ExtensionFactory[] => {
  const standalone = session.standalone === true;
  return [
    safetyExtension,
    makeTasksExtension(stateRoot, session.durableSessionId, { standalone }),
    makeGoalExtension(stateRoot, session.durableSessionId, { standalone }),
    processExtension,
    searchBoundsExtension,
    ...(standalone ? [titleExtension] : []),
  ];
};
