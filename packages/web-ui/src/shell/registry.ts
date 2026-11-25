import { screens as inbox } from "../features/inbox/index.js";
import { screens as records } from "../features/records/index.js";
import { screens as routines } from "../features/routines/index.js";
import { screens as sessions } from "../features/sessions/index.js";
import { screens as skills } from "../features/skills/index.js";
import { composeScreens } from "../screens/index.js";

/**
 * The panel's screens, composed from one module per feature area in this
 * fixed order. A later area replaces an earlier area's entry with its id and
 * adds the ids that are new.
 */
export const SCREENS = composeScreens([
  records,
  routines,
  sessions,
  inbox,
  skills,
]);
