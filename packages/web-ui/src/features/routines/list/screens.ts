import type { ScreenEntry } from "../../../screens/index.js";
import { ImportRoutinesScreen } from "../import-plan/index.js";
import { CreateRoutineScreen } from "../operations/index.js";

import { RoutinesListScreen } from "./list.js";
import { RoutineRunsScreen } from "./runs.js";

/**
 * The Routines and runs screens. `routines` replaces the list the records
 * area holds and keeps its place; the others follow in navigation order.
 */
export const screens: readonly ScreenEntry[] = [
  { id: "routines", label: "Routines", screen: RoutinesListScreen },
  { id: "routine-runs", label: "Runs", screen: RoutineRunsScreen },
  { id: "routine-new", label: "New routine", screen: CreateRoutineScreen },
  {
    id: "import-routines",
    label: "Import",
    screen: ImportRoutinesScreen,
  },
];
