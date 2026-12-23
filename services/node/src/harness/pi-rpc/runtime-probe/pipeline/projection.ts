import {
  type PiRpcRuntimeProbeResult,
  RUNTIME_PROBE_SCHEMA_VERSION,
  runtimeProbeResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../runtime/errors/index.js";
import type { PiRpcFailure } from "../../contract/index.js";

const probeBase = {
  adapter: "pi-rpc",
  authority: {
    modelTurn: false,
    ownerKind: "pi-rpc-probe",
    prompt: false,
    scope: "request",
    session: false,
    tools: false,
    workspace: false,
  },
  method: "runtime.probe",
  operations: ["set_auto_retry", "set_auto_compaction", "get_state"],
  releaseQualified: false,
  runtime: "pi",
  schemaVersion: RUNTIME_PROBE_SCHEMA_VERSION,
  transport: "stdio-jsonl",
} as const;

type WithoutProbeBase<T> = T extends unknown
  ? Omit<T, keyof typeof probeBase>
  : never;

type PiRpcProbeProjection = WithoutProbeBase<PiRpcRuntimeProbeResult>;

export const projectResult = (
  input: PiRpcProbeProjection,
): Effect.Effect<PiRpcRuntimeProbeResult, NodeRuntimeError> => {
  const parsed = runtimeProbeResultSchema.safeParse({ ...probeBase, ...input });
  return parsed.success
    ? Effect.succeed(parsed.data as PiRpcRuntimeProbeResult)
    : Effect.fail(
        makeNodeRuntimeError(
          "internal_error",
          "The Pi RPC probe result could not be projected safely.",
        ),
      );
};

export const unavailable = (
  reason: "executable_not_found" | "integration_not_authorized",
) => projectResult({ reason, status: "unavailable" });

export const incompatible = (
  reason:
    | "automatic_work_disable_failed"
    | "handshake_failed"
    | "identity_mismatch"
    | "platform_unsupported"
    | "protocol_invalid"
    | "unsupported_version",
  executableVersion?: string,
) =>
  projectResult({
    ...(executableVersion === undefined ? {} : { executableVersion }),
    reason,
    status: "incompatible",
  });

export const piFailureReason = (
  failure: PiRpcFailure,
):
  | "automatic_work_disable_failed"
  | "handshake_failed"
  | "identity_mismatch"
  | "protocol_invalid" => {
  if (failure.reason === "command_rejected")
    return "automatic_work_disable_failed";
  if (failure.reason === "invalid_request") return "identity_mismatch";
  if (
    failure.reason === "input_limit_exceeded" ||
    failure.reason === "output_limit_exceeded" ||
    failure.reason === "protocol_invalid"
  )
    return "protocol_invalid";
  return "handshake_failed";
};
