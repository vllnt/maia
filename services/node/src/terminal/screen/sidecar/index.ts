export {
  type CandidateSpec,
  candidateSpecs,
  developmentRootFromNodeExecutable,
  posixUidError,
  requireBinary,
  resolveRealPath,
} from "./candidates.js";
export { type LineOutcome } from "./line-buffer.js";
export {
  MAX_SCREEN_REPLY_BYTES,
  MAX_SCREEN_REQUEST_BYTES,
  SCREEN_RPC_TIMEOUT_MS,
  type ScreenSidecarHandle,
  type ScreenSidecarOptions,
  type ScreenSidecarRequest,
  type ScreenSidecarSnapshot,
} from "./protocol.js";
export { pumpStdout, sendSidecarRequest, spawnInScope } from "./transport.js";
export { transport } from "./wire.js";
