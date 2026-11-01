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
  hasTerminalReadGap,
  terminalGapRecoveryGuidance,
  terminalOutputGapGuidance,
  terminalPrunedHistoryGuidance,
} from "./projection.ts";
