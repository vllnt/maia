export {
  asNodeRuntimeError,
  failureDetailOf,
  isTransientRuntimeFailure,
  makeNodeRuntimeError,
  makeProcessExitError,
  makeSaturatedError,
  makeStorageIncompatibleError,
  NodeRuntimeError,
  type NodeRuntimeErrorCode,
  type SaturationKind,
  toProtocolError,
} from "./errors.js";
export { fenceUnknownOutcome } from "./unknown-outcome.js";
