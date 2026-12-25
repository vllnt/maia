import {
  AGENT_ID,
  BUILD,
  commandOf,
  FULL,
  type Held,
  ORCHARD_COMMAND,
  PROJECT_ID,
  ROUTINE_ID,
  SESSION_ID,
} from "./node.js";

/** A Node on which an earlier apply made every importable item of the synthetic file. */
export const APPLIED: Held = {
  ...FULL,
  applied: {
    [commandOf("agents", "agent-reviewer")]: AGENT_ID,
    [commandOf("hosts", "host-build")]: BUILD.name,
    [commandOf("routines", "routine-digest")]: ROUTINE_ID,
    [commandOf("sessions", "session-41")]: SESSION_ID,
    [ORCHARD_COMMAND]: PROJECT_ID,
  },
};
