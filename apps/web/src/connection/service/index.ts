export type { ChangeFeed, Interest, Wake } from "./changes";
export {
  CHANGE_SETTLE,
  concerns,
  INSTANCE_READ_DEADLINE,
  makeChangeFeed,
  makeLink,
  pageShown,
  SAFETY_EVERY,
  ticksWhile,
} from "./changes";
export type { ConnectionService, Rechecker } from "./connection";
export { changeFeedOf, Connection, makeConnection } from "./connection";
export type { ReadGate } from "./gate";
export { makeReadGate } from "./gate";
