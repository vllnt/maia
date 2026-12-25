/** The selection a create that names none takes (UXF-8-r1); the executor scope owns the binding it reads. */
export { readSessionDefaults } from "../executor/index.js";
export { claimsManagerSlot } from "./admission.js";
export { createSession, sessionCreateResultFromCommand } from "./create.js";
export { persistSessionAndMailbox } from "./persist.js";
export { makeSession, withManagerTitle } from "./prepare.js";
export {
  type CreateSessionInput,
  type CreateSessionWorktree,
  readWorkspaceSnapshot,
  type SessionDelegation,
} from "./request.js";
