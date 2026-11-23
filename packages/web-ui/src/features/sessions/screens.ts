import type { ScreenEntry } from "../../screens/index.js";

import { AgentsScreen } from "./agents/index.js";
import { SessionsScreen } from "./session/index.js";

/**
 * The Sessions screen (list, detail with live transcript, steer and goal) and
 * the Agents screen, which replaces the records area's `agents` in place.
 */
export const screens: readonly ScreenEntry[] = [
  { id: "agents", label: "Agents", screen: AgentsScreen },
  { id: "sessions", label: "Sessions", screen: SessionsScreen },
];
