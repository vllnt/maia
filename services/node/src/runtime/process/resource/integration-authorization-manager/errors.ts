import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  makeSaturatedError,
  type NodeRuntimeError,
} from "../../../errors/index.js";

export const launchDenied = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "transport_failed",
    "The process consumer is not source-enabled.",
  );

export const launchLocallyFenced = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "transport_failed",
    "The process consumer is locally fenced after a durable authorization failure.",
  );

export const lateLaunch = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "deadline_exceeded",
    "The vendor process took too long to launch, so Maia did not start it. Try again.",
    true,
  );

export const managerError = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("transport_failed", message);

export const probeLimitReached = (): NodeRuntimeError =>
  makeSaturatedError(
    "admission",
    "The integration authorization's read probes are all in use.",
  );

export const storageFailure = (
  error: unknown,
  message: string,
): NodeRuntimeError => asNodeRuntimeError(error, "storage_failed", message);
