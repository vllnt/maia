export {
  decodeTerminalBase64,
  encodeTerminalBase64,
  terminalLineFeedCount,
} from "./codec.ts";
export {
  advanceTerminalOutputCursor,
  type TerminalOutputBatch,
} from "./output.ts";
export {
  acquiredTerminalRevision,
  findTerminalEventGap,
  terminalGapRecoveryGuidance,
} from "./projection.ts";
