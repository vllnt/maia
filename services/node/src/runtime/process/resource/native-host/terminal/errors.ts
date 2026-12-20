import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../errors/index.js";

export const terminalOutcomeUnknown = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "outcome_unknown",
    "The Maia native Terminal operation acknowledgement is unknown and must not be replayed.",
  );

export const terminalInputSaturated = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "saturated",
    "The Maia native Terminal input buffer is saturated.",
  );
