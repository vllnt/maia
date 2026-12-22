import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

export const encoder = new TextEncoder();

export const decoder = new TextDecoder("utf-8", { fatal: true });

export const unavailable = (message: string) =>
  makeNodeRuntimeError("command_not_implemented", message);

export const transport = (message: string, retryable = true) =>
  makeNodeRuntimeError("transport_failed", message, retryable);
