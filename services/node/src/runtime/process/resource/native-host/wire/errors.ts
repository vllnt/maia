import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../errors/index.js";
import { ProcessHostProtocolError } from "../protocol/index.js";

export const protocolError = (cause?: unknown): NodeRuntimeError =>
  makeNodeRuntimeError(
    "frame_invalid",
    cause instanceof ProcessHostProtocolError
      ? `The Maia native process-host protocol failed closed (${cause.reason}).`
      : "The Maia native process-host protocol failed closed.",
  );
