export {
  decodeTerminalBase64,
  encodeTerminalBase64,
  terminalLineFeedCount,
} from "./codec";
export {
  advanceTerminalOutputCursor,
  type TerminalOutputBatch,
} from "./output";
export {
  acquiredTerminalRevision,
  findTerminalEventGap,
  terminalGapRecoveryGuidance,
} from "./projection";
