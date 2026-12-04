export {
  type BridgeReaderInput,
  makeBridgeChildReader,
} from "./bridge-reader.js";
export {
  MAX_REMOTE_CHILD_DETAIL_BYTES,
  readRemoteChildren,
  REMOTE_CHILD_READ_INTERVAL,
  remoteChildDetail,
  type RemoteChildReader,
  requestWakesOf,
  startRemoteChildWakes,
  turnWakesOf,
} from "./remote.js";
