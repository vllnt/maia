import type { ScreenEntry } from "../../screens/index.js";

import { AgentsScreen } from "./agents.js";
import { InteractionsScreen } from "./interactions.js";
import { RoutinesScreen } from "./routines.js";

/** The record lists the panel starts with, in navigation order. */
export const screens: readonly ScreenEntry[] = [
  { id: "agents", label: "Agents", screen: AgentsScreen },
  { id: "routines", label: "Routines", screen: RoutinesScreen },
  { id: "interactions", label: "Interactions", screen: InteractionsScreen },
];
