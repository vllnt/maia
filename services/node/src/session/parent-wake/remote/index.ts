export {
  type BridgeReaderInput,
  makeBridgeChildReader,
} from "./bridge-reader.js";
export {
  callsForRead,
  followedWatches,
  MAX_REMOTE_CHILD_DETAIL_BYTES,
  readRemoteChildren,
  REMOTE_CHILD_READ_INTERVAL,
  remoteChildDetail,
  type RemoteChildReader,
  requestWakesOf,
  startRemoteChildWakes,
  STREAMS_UNSUPPORTED_CODE,
  turnWakesOf,
} from "./remote.js";
