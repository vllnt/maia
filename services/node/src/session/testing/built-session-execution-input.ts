import { Effect, Schema } from "effect";

import { BuiltSessionAuthorityFailure } from "./built-session-execution-failure.js";
import { builtSessionExecutionLimits } from "./built-session-execution-policy.js";
import type { FakeProviderScript } from "./built-session-execution-provider.js";
import { freezeSnapshot } from "./built-session-execution-snapshot.js";
import {
  gateBoundedPlainData,
  plainDataShape,
} from "./built-session-structural-gate.js";

const plainDataValues = (
  value: unknown,
  allowed: ReadonlySet<string>,
  label: string,
): Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${label} must be a plain record.`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`${label} must have a plain or null prototype.`);
  }
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key === "symbol")) {
    throw new TypeError(`${label} cannot contain symbol keys.`);
  }
  return (keys as string[]).reduce<Record<string, unknown>>((output, key) => {
    if (!allowed.has(key)) throw new TypeError(`${label} has an excess key.`);
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor)) {
      throw new TypeError(`${label} requires data descriptors only.`);
    }
    output[key] = descriptor.value;
    return output;
  }, {});
};

const boundedUtf8ChunkEnd = (value: string, index: number): number => {
  const proposed = Math.min(value.length, index + 256);
  const finalPoint = value.codePointAt(proposed - 1) ?? 0;
  return finalPoint > 65_535 && proposed < value.length
    ? proposed + 1
    : proposed;
};

const scanBoundedUtf8Length = (
  value: string,
  maximum: number,
  state: { readonly bytes: number; readonly index: number },
): number => {
  if (state.index >= value.length || state.bytes > maximum) return state.bytes;
  const end = boundedUtf8ChunkEnd(value, state.index);
  const chunk = value.slice(state.index, end);
  const nextBytes = state.bytes + new TextEncoder().encode(chunk).byteLength;
  return scanBoundedUtf8Length(value, maximum, {
    bytes: nextBytes,
    index: end,
  });
};

const boundedUtf8Length = (value: string, maximum: number): number =>
  scanBoundedUtf8Length(value, maximum, { bytes: 0, index: 0 });

const outcomeSchema = Schema.Literals([
  "defect",
  "empty",
  "eof",
  "invalid",
  "late",
  "lost",
  "never",
  "ok",
  "populated",
]);
const gateSchema = Schema.Literals([
  "empty",
  "exit",
  "open",
  "prepare",
  "start",
  "startAck",
  "terminate",
]);
const scriptSchema = Schema.Struct({
  census: Schema.optionalKey(outcomeSchema),
  censusDefectOnCall: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 32, minimum: 1 })),
  ),
  censusNeverOnCall: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 32, minimum: 1 })),
  ),
  defectAfterPrepared: Schema.optionalKey(Schema.Boolean),
  descendantAfterStart: Schema.optionalKey(Schema.Boolean),
  emptyProof: Schema.optionalKey(outcomeSchema),
  exitCode: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 255, minimum: -1 })),
  ),
  handleOwnerKind: Schema.optionalKey(
    Schema.Literals(["built-session-cli", "built-session-node"]),
  ),
  heldGates: Schema.optionalKey(
    Schema.Array(gateSchema).check(Schema.isMaxLength(7)),
  ),
  helperEofAt: Schema.optionalKey(
    Schema.Literals(["after_prepared", "before_prepared", "during_cleanup"]),
  ),
  identityMismatch: Schema.optionalKey(Schema.Boolean),
  open: Schema.optionalKey(outcomeSchema),
  openDefectOnCall: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 32, minimum: 1 })),
  ),
  populatedEmpty: Schema.optionalKey(Schema.Boolean),
  populatedSessionEmpty: Schema.optionalKey(Schema.Boolean),
  postDeadline: Schema.optionalKey(Schema.Boolean),
  prepare: Schema.optionalKey(outcomeSchema),
  reclaim: Schema.optionalKey(outcomeSchema),
  sessionEmptyProof: Schema.optionalKey(outcomeSchema),
  start: Schema.optionalKey(outcomeSchema),
  stderrError: Schema.optionalKey(Schema.Boolean),
  stdinError: Schema.optionalKey(Schema.Boolean),
  stdout: Schema.optionalKey(Schema.String),
  stdoutError: Schema.optionalKey(Schema.Boolean),
  terminate: Schema.optionalKey(outcomeSchema),
});
const optionsSchema = Schema.Struct({
  admissionPermits: Schema.optionalKey(
    Schema.Int.check(
      Schema.isBetween({
        maximum: builtSessionExecutionLimits.admissionPermits,
        minimum: 1,
      }),
    ),
  ),
});
const abortSignalAborted = Object.getOwnPropertyDescriptor(
  AbortSignal.prototype,
  "aborted",
)?.get;

export const isBrandSafeAbortSignal = (
  value: unknown,
): value is AbortSignal => {
  if (value === null || typeof value !== "object") return false;
  if (Object.getPrototypeOf(value) !== AbortSignal.prototype) return false;
  if (typeof abortSignalAborted !== "function") return false;
  if (Object.getOwnPropertyDescriptor(value, "aborted") !== undefined) {
    return false;
  }
  try {
    abortSignalAborted.call(value);
    return true;
  } catch {
    return false;
  }
};

const abortSignalSchema = Schema.Union([
  Schema.declare(isBrandSafeAbortSignal),
  Schema.Undefined,
]);
const requestSchema = Schema.Struct({
  abortSignal: Schema.optionalKey(abortSignalSchema),
  allowTestProvider: Schema.optionalKey(
    Schema.Union([Schema.Boolean, Schema.Undefined]),
  ),
  cleanupReserveMilliseconds: Schema.Number,
  cliArguments: Schema.Array(Schema.String),
  environment: Schema.Record(
    Schema.String,
    Schema.Union([Schema.String, Schema.Undefined]),
  ),
  maximumTotalMilliseconds: Schema.Number,
  maxOutputBytes: Schema.Number,
  ownerKind: Schema.Literals(["built-session-cli", "built-session-node"]),
  program: Schema.String,
  rootPath: Schema.optionalKey(Schema.Union([Schema.String, Schema.Undefined])),
  sessionAuthorityId: Schema.optionalKey(
    Schema.Union([Schema.String, Schema.Undefined]),
  ),
  stdin: Schema.optionalKey(Schema.Union([Schema.String, Schema.Undefined])),
});
const createSessionSchema = Schema.Struct({
  rootPath: Schema.optionalKey(Schema.String),
});
const ownedRootSchema = Schema.Struct({
  createdAt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  deadline: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  parentDirectory: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(4096),
  ),
  sessionAuthorityId: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(128),
  ),
});
const sessionEmptyInputSchema = Schema.Struct({
  cleanupReserveMilliseconds: Schema.Number,
  maximumTotalMilliseconds: Schema.Number,
  sessionAuthorityId: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(128),
  ),
});
const removeRootSchema = Schema.Struct({
  rootPath: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(4096),
  ),
});
const identityValueSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
);
const rootPathValueSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4096),
);
const supervisedCliSchema = Schema.Struct({
  abortSignal: Schema.optionalKey(abortSignalSchema),
  allowTestProvider: Schema.optionalKey(
    Schema.Union([Schema.Boolean, Schema.Undefined]),
  ),
  cliArguments: Schema.Array(Schema.String),
  deadlineMilliseconds: Schema.Number,
  environment: Schema.Record(
    Schema.String,
    Schema.Union([Schema.String, Schema.Undefined]),
  ),
  forceKillAfterMilliseconds: Schema.Number,
  maxOutputBytes: Schema.Number,
  postKillWaitMilliseconds: Schema.Number,
  program: Schema.String,
  rootPath: Schema.optionalKey(Schema.Union([Schema.String, Schema.Undefined])),
  sessionAuthorityId: Schema.optionalKey(
    Schema.Union([Schema.String, Schema.Undefined]),
  ),
  stdin: Schema.optionalKey(Schema.Union([Schema.String, Schema.Undefined])),
  streamSettleMilliseconds: Schema.Number,
});
export type DecodedSupervisedCliRequest = typeof supervisedCliSchema.Type;
const boundedBytesSchema = Schema.Struct({
  bytes: Schema.Array(
    Schema.Int.check(Schema.isBetween({ maximum: 255, minimum: 0 })),
  ),
  stored: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
const boundedExitSchema = Schema.Struct({
  code: Schema.Int,
  stderr: boundedBytesSchema,
  stdout: boundedBytesSchema,
});
const censusSchema = Schema.Struct({
  helpersCreated: Schema.Int.check(
    Schema.isBetween({ maximum: 1, minimum: 0 }),
  ),
  targetsCreated: Schema.Int.check(
    Schema.isBetween({ maximum: 1, minimum: 0 }),
  ),
});

const decode = <TSchema extends Schema.Top>(schema: TSchema, input: unknown) =>
  Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(input);

const invalid = (message: string) =>
  new BuiltSessionAuthorityFailure({ message, reason: "spawn" });

const officialScriptKeys = new Set([
  "census",
  "censusDefectOnCall",
  "censusNeverOnCall",
  "openDefectOnCall",
  "defectAfterPrepared",
  "descendantAfterStart",
  "emptyProof",
  "exitCode",
  "handleOwnerKind",
  "heldGates",
  "helperEofAt",
  "identityMismatch",
  "open",
  "populatedEmpty",
  "populatedSessionEmpty",
  "postDeadline",
  "prepare",
  "reclaim",
  "sessionEmptyProof",
  "start",
  "stderrError",
  "stdinError",
  "stdout",
  "stdoutError",
  "terminate",
]);

const invocationKeys = new Set([
  "abortSignal",
  "allowTestProvider",
  "cleanupReserveMilliseconds",
  "cliArguments",
  "environment",
  "maximumTotalMilliseconds",
  "maxOutputBytes",
  "ownerKind",
  "program",
  "rootPath",
  "sessionAuthorityId",
  "stdin",
]);

const fieldsFor = (
  keys: ReadonlySet<string>,
): Readonly<Record<string, typeof plainDataShape.scalar>> =>
  Object.fromEntries([...keys].map((key) => [key, plainDataShape.scalar]));

const officialScriptShape = plainDataShape.record({
  ...fieldsFor(officialScriptKeys),
  heldGates: plainDataShape.array(plainDataShape.scalar, 7),
});
const harnessOptionsShape = plainDataShape.record({
  admissionPermits: undefined,
});
const invocationShape = plainDataShape.record({
  ...fieldsFor(invocationKeys),
  abortSignal: plainDataShape.opaque(isBrandSafeAbortSignal),
  cliArguments: plainDataShape.array(
    plainDataShape.scalar,
    builtSessionExecutionLimits.maxArgumentCount,
  ),
  environment: plainDataShape.dictionary(
    plainDataShape.scalar,
    builtSessionExecutionLimits.maxEnvironmentCount,
  ),
});
const invocationBoundaryShape = plainDataShape.record({
  ...fieldsFor(invocationKeys),
  abortSignal: plainDataShape.opaque(isBrandSafeAbortSignal),
  cliArguments: plainDataShape.array(plainDataShape.scalar),
  environment: plainDataShape.dictionary(plainDataShape.scalar),
});
const createSessionShape = plainDataShape.record({ rootPath: undefined });
const ownedRootShape = plainDataShape.record({
  createdAt: undefined,
  deadline: undefined,
  parentDirectory: undefined,
  sessionAuthorityId: undefined,
});
const sessionEmptyShape = plainDataShape.record({
  cleanupReserveMilliseconds: undefined,
  maximumTotalMilliseconds: undefined,
  sessionAuthorityId: undefined,
});
const removeRootShape = plainDataShape.record({ rootPath: undefined });
const boundedBytesShape = plainDataShape.record({
  bytes: plainDataShape.array(
    plainDataShape.scalar,
    builtSessionExecutionLimits.maxOutputBytes,
  ),
  stored: undefined,
});
const boundedExitShape = plainDataShape.record({
  code: undefined,
  stderr: boundedBytesShape,
  stdout: boundedBytesShape,
});
const censusShape = plainDataShape.record({
  helpersCreated: undefined,
  targetsCreated: undefined,
});
const supervisedCliShape = plainDataShape.record({
  abortSignal: plainDataShape.opaque(isBrandSafeAbortSignal),
  allowTestProvider: undefined,
  cliArguments: plainDataShape.array(
    plainDataShape.scalar,
    builtSessionExecutionLimits.maxArgumentCount,
  ),
  deadlineMilliseconds: undefined,
  environment: plainDataShape.dictionary(plainDataShape.scalar),
  forceKillAfterMilliseconds: undefined,
  maxOutputBytes: undefined,
  postKillWaitMilliseconds: undefined,
  program: undefined,
  rootPath: undefined,
  sessionAuthorityId: undefined,
  stdin: undefined,
  streamSettleMilliseconds: undefined,
});

const gateAndDecode = <TSchema extends Schema.Top>(
  schema: TSchema,
  shape: Parameters<typeof gateBoundedPlainData>[1],
  input: unknown,
) =>
  gateBoundedPlainData(input, shape).pipe(
    Effect.flatMap((plain) => decode(schema, plain)),
  );

const officialScriptValues = (input: unknown): Record<string, unknown> => {
  const values = plainDataValues(
    input ?? {},
    officialScriptKeys,
    "official fake script",
  );
  const gates = values.heldGates;
  if (!Array.isArray(gates) && gates !== undefined) {
    throw new TypeError("heldGates must be an array.");
  }
  if (Array.isArray(gates) && gates.length > 7) {
    throw new TypeError("heldGates is too long.");
  }
  if (Array.isArray(gates)) freezeSnapshot(gates);
  const stdout = values.stdout;
  const tooLarge =
    typeof stdout === "string" &&
    boundedUtf8Length(stdout, builtSessionExecutionLimits.maxOutputBytes) >
      builtSessionExecutionLimits.maxOutputBytes;
  if (tooLarge) throw new TypeError("stdout exceeds its UTF-8 byte bound.");
  return values;
};

const invocationValues = (input: unknown): Record<string, unknown> => {
  const values = plainDataValues(input, invocationKeys, "invocation request");
  const arguments_ = values.cliArguments;
  if (
    !Array.isArray(arguments_) ||
    arguments_.length > builtSessionExecutionLimits.maxArgumentCount
  ) {
    throw new TypeError("cliArguments exceeds its hard bound.");
  }
  freezeSnapshot(arguments_);
  const environment = plainDataValues(
    values.environment,
    new Set(Object.keys(values.environment ?? {})),
    "invocation environment",
  );
  if (
    Object.keys(environment).length >
    builtSessionExecutionLimits.maxEnvironmentCount
  ) {
    throw new TypeError("environment exceeds its hard bound.");
  }
  if (
    values.abortSignal !== undefined &&
    !isBrandSafeAbortSignal(values.abortSignal)
  ) {
    throw new TypeError("abortSignal must be an AbortSignal.");
  }
  return values;
};

export const decodeOfficialFakeScript = (input: unknown) =>
  gateBoundedPlainData(input ?? {}, officialScriptShape).pipe(
    Effect.flatMap((plain) =>
      Effect.try({
        catch: () =>
          invalid("The official fake script failed structural validation."),
        try: () => officialScriptValues(plain),
      }),
    ),
    Effect.flatMap((values) => decode(scriptSchema, values)),
    Effect.map(
      (decoded) =>
        freezeSnapshot({
          ...decoded,
          heldGates:
            decoded.heldGates === undefined
              ? undefined
              : [...decoded.heldGates],
        }) as FakeProviderScript,
    ),
    Effect.mapError(() =>
      invalid("The official fake script failed schema validation."),
    ),
  );

export const decodeHarnessOptions = (input: unknown) =>
  gateBoundedPlainData(input ?? {}, harnessOptionsShape).pipe(
    Effect.flatMap((values) => decode(optionsSchema, values)),
    Effect.map((decoded) => freezeSnapshot({ ...decoded })),
    Effect.mapError(() =>
      invalid("The official harness options failed schema validation."),
    ),
  );

export const decodeInvocationRequest = (input: unknown) =>
  gateBoundedPlainData(input, invocationShape).pipe(
    Effect.flatMap((plain) =>
      Effect.try({
        catch: () =>
          invalid("The invocation request failed structural validation."),
        try: () => invocationValues(plain),
      }),
    ),
    Effect.flatMap((values) => decode(requestSchema, values)),
    Effect.map((decoded) => ({
      ...decoded,
      cliArguments: Object.freeze([...decoded.cliArguments]),
      environment: Object.freeze({ ...decoded.environment }),
    })),
    Effect.mapError(() =>
      invalid("The invocation request failed schema validation."),
    ),
  );

export const gateInvocationRequest = (input: unknown) =>
  gateBoundedPlainData(input, invocationBoundaryShape);

export const decodeCreateSessionInput = (input: unknown) =>
  gateAndDecode(createSessionSchema, createSessionShape, input);

export const decodeOwnedRootInput = (input: unknown) =>
  gateAndDecode(ownedRootSchema, ownedRootShape, input);

export const decodeSessionEmptyInput = (input: unknown) =>
  gateAndDecode(sessionEmptyInputSchema, sessionEmptyShape, input);

export const decodeRemoveRootInput = (input: unknown) =>
  gateAndDecode(removeRootSchema, removeRootShape, input);

export const decodeBoundedExit = (input: unknown) =>
  gateAndDecode(boundedExitSchema, boundedExitShape, input);

export const decodeCensus = (input: unknown) =>
  gateAndDecode(censusSchema, censusShape, input);

export const decodeIdentityInput = (input: unknown) =>
  gateAndDecode(identityValueSchema, plainDataShape.scalar, input);

export const decodeRootPathInput = (input: unknown) =>
  gateAndDecode(rootPathValueSchema, plainDataShape.scalar, input);

export const decodeSupervisedCliRequest = (input: unknown) =>
  gateAndDecode(supervisedCliSchema, supervisedCliShape, input);
