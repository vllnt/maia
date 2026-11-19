import * as Schema from "effect/Schema";

import { EXECUTOR_IDS } from "../executor/index.js";

import { RUNTIME_PROBE_SCHEMA_VERSION } from "./version.js";

const executableVersionEffectSchema = Schema.String.check(
  Schema.isBetweenLength(5, 64),
  Schema.isPattern(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u),
);

const durationMillisecondsEffectSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(5000),
);

const platformEffectSchema = Schema.Struct({
  family: Schema.String.check(Schema.isBetweenLength(1, 32)),
  os: Schema.String.check(Schema.isBetweenLength(1, 32)),
});

const runtimeProbeBaseFields = {
  adapter: Schema.Literal("codex-app-server"),
  method: Schema.Literal("runtime.probe"),
  runtime: Schema.Literal("codex"),
  schemaVersion: Schema.Literal(RUNTIME_PROBE_SCHEMA_VERSION),
  transport: Schema.Literal("stdio-jsonl"),
} as const;

const codexProbeResultEffectSchema = (() => {
  const result = Schema.Struct({
    ...runtimeProbeBaseFields,
    executableVersion: Schema.optional(executableVersionEffectSchema),
    handshakeMilliseconds: Schema.optional(durationMillisecondsEffectSchema),
    platform: Schema.optional(platformEffectSchema),
    reason: Schema.optional(
      Schema.Literals([
        "executable_not_found",
        "handshake_failed",
        "platform_unsupported",
        "protocol_invalid",
        "unsupported_version",
      ]),
    ),
    status: Schema.Literals(["incompatible", "ready", "unavailable"]),
  });
  type Result = typeof result.Type;
  type Common = Omit<
    Result,
    | "executableVersion"
    | "handshakeMilliseconds"
    | "platform"
    | "reason"
    | "status"
  >;
  type CodexProbeResult =
    | (Common & {
        readonly executableVersion: string;
        readonly handshakeMilliseconds: number;
        readonly platform: typeof platformEffectSchema.Type;
        readonly status: "ready";
      })
    | (Common & {
        readonly executableVersion?: string;
        readonly reason:
          | "handshake_failed"
          | "platform_unsupported"
          | "protocol_invalid"
          | "unsupported_version";
        readonly status: "incompatible";
      })
    | (Common & {
        readonly reason: "executable_not_found";
        readonly status: "unavailable";
      });

  return result.pipe(
    Schema.refine(
      (value): value is CodexProbeResult => {
        const readyFieldsAbsent =
          !Object.hasOwn(value, "handshakeMilliseconds") &&
          !Object.hasOwn(value, "platform");
        switch (value.status) {
          case "unavailable":
            return (
              readyFieldsAbsent &&
              !Object.hasOwn(value, "executableVersion") &&
              Object.hasOwn(value, "reason") &&
              value.reason === "executable_not_found"
            );
          case "incompatible":
            return (
              readyFieldsAbsent &&
              Object.hasOwn(value, "reason") &&
              value.reason !== "executable_not_found"
            );
          case "ready":
            return (
              Object.hasOwn(value, "executableVersion") &&
              value.executableVersion !== undefined &&
              Object.hasOwn(value, "handshakeMilliseconds") &&
              value.handshakeMilliseconds !== undefined &&
              Object.hasOwn(value, "platform") &&
              value.platform !== undefined &&
              !Object.hasOwn(value, "reason")
            );
        }
      },
      { expected: "a Codex probe result consistent with its status" },
    ),
  );
})();

const piRpcProbeBaseFields = {
  adapter: Schema.Literal("pi-rpc"),
  authority: Schema.Struct({
    modelTurn: Schema.Literal(false),
    ownerKind: Schema.Literal("pi-rpc-probe"),
    prompt: Schema.Literal(false),
    scope: Schema.Literal("request"),
    session: Schema.Literal(false),
    tools: Schema.Literal(false),
    workspace: Schema.Literal(false),
  }),
  method: Schema.Literal("runtime.probe"),
  operations: Schema.Tuple([
    Schema.Literal("set_auto_retry"),
    Schema.Literal("set_auto_compaction"),
    Schema.Literal("get_state"),
  ]),
  releaseQualified: Schema.Literal(false),
  runtime: Schema.Literal(EXECUTOR_IDS.pi),
  schemaVersion: Schema.Literal(RUNTIME_PROBE_SCHEMA_VERSION),
  transport: Schema.Literal("stdio-jsonl"),
} as const;

type PiRpcProbeCorrelation = {
  readonly automaticCompactionEnabled?: false;
  readonly automaticRetryEnabled?: false;
  readonly executableVersion?: string;
  readonly handshakeMilliseconds?: number;
  readonly platform?: typeof platformEffectSchema.Type;
  readonly reason?: string;
  readonly status: "incompatible" | "ready" | "unavailable";
};

const piRpcReadyFieldsAreAbsent = (value: PiRpcProbeCorrelation): boolean =>
  !Object.hasOwn(value, "automaticCompactionEnabled") &&
  !Object.hasOwn(value, "automaticRetryEnabled") &&
  !Object.hasOwn(value, "handshakeMilliseconds") &&
  !Object.hasOwn(value, "platform");

const piRpcProbeIsCorrelated = (value: PiRpcProbeCorrelation): boolean => {
  const readyFieldsAbsent = piRpcReadyFieldsAreAbsent(value);
  if (value.status === "unavailable") {
    return (
      readyFieldsAbsent &&
      !Object.hasOwn(value, "executableVersion") &&
      Object.hasOwn(value, "reason") &&
      (value.reason === "executable_not_found" ||
        value.reason === "integration_not_authorized")
    );
  }
  if (value.status === "incompatible") {
    return (
      readyFieldsAbsent &&
      Object.hasOwn(value, "reason") &&
      value.reason !== "executable_not_found" &&
      value.reason !== "integration_not_authorized"
    );
  }
  return (
    value.automaticCompactionEnabled === false &&
    value.automaticRetryEnabled === false &&
    value.executableVersion !== undefined &&
    value.handshakeMilliseconds !== undefined &&
    value.platform !== undefined &&
    !Object.hasOwn(value, "reason")
  );
};

const piRpcProbeResultEffectSchema = (() => {
  const result = Schema.Struct({
    ...piRpcProbeBaseFields,
    automaticCompactionEnabled: Schema.optional(Schema.Literal(false)),
    automaticRetryEnabled: Schema.optional(Schema.Literal(false)),
    executableVersion: Schema.optional(executableVersionEffectSchema),
    handshakeMilliseconds: Schema.optional(durationMillisecondsEffectSchema),
    platform: Schema.optional(platformEffectSchema),
    reason: Schema.optional(
      Schema.Literals([
        "automatic_work_disable_failed",
        "executable_not_found",
        "handshake_failed",
        "identity_mismatch",
        "integration_not_authorized",
        "platform_unsupported",
        "protocol_invalid",
        "unsupported_version",
      ]),
    ),
    status: Schema.Literals(["incompatible", "ready", "unavailable"]),
  });
  type Result = typeof result.Type;
  type Common = Omit<
    Result,
    | "automaticCompactionEnabled"
    | "automaticRetryEnabled"
    | "executableVersion"
    | "handshakeMilliseconds"
    | "platform"
    | "reason"
    | "status"
  >;
  type PiRpcProbeResult =
    | (Common & {
        readonly automaticCompactionEnabled: false;
        readonly automaticRetryEnabled: false;
        readonly executableVersion: string;
        readonly handshakeMilliseconds: number;
        readonly platform: typeof platformEffectSchema.Type;
        readonly status: "ready";
      })
    | (Common & {
        readonly executableVersion?: string;
        readonly reason:
          | "automatic_work_disable_failed"
          | "handshake_failed"
          | "identity_mismatch"
          | "platform_unsupported"
          | "protocol_invalid"
          | "unsupported_version";
        readonly status: "incompatible";
      })
    | (Common & {
        readonly reason: "executable_not_found" | "integration_not_authorized";
        readonly status: "unavailable";
      });

  return result.pipe(
    Schema.refine(
      (value): value is PiRpcProbeResult =>
        piRpcProbeIsCorrelated(value as PiRpcProbeCorrelation),
      { expected: "a Pi RPC probe result consistent with its status" },
    ),
  );
})();

export const runtimeProbeParametersEffectSchema = Schema.Union([
  Schema.Struct({ runtime: Schema.Literal("codex") }),
  Schema.Struct({ runtime: Schema.Literal("pi-rpc") }),
]);

export const runtimeProbeResultEffectSchema = Schema.Union([
  codexProbeResultEffectSchema,
  piRpcProbeResultEffectSchema,
]);

export const runtimeRequestPayloadEffectSchema = Schema.Struct({
  method: Schema.Literal("runtime.probe"),
  parameters: runtimeProbeParametersEffectSchema,
});
