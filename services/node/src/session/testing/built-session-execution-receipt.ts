import { createHash } from "node:crypto";

import { Effect, Schema } from "effect";

import type { BuiltSessionReceiptVerifier } from "./built-session-execution-authenticator.js";
import { BuiltSessionAuthorityFailure } from "./built-session-execution-failure.js";
import type { BuiltSessionOwnerKind } from "./built-session-execution-policy.js";
import {
  type BuiltSessionDecoderError,
  gateBoundedPlainData,
  plainDataShape,
} from "./built-session-structural-gate.js";

const hexDigestSchema = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{64}$/u),
);
const identitySchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
);
const artifactSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4096),
);
const monotonicSchema = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0));

const receiptIdentityFields = {
  artifactIdentity: artifactSchema,
  attestation: hexDigestSchema,
  authorityId: identitySchema,
  boundaryId: identitySchema,
  deadline: monotonicSchema,
  invocationId: identitySchema,
  order: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  providerName: identitySchema,
  providerVersion: identitySchema,
  registrationDigest: hexDigestSchema,
  requestDigest: hexDigestSchema,
  rootIdentity: hexDigestSchema,
  sessionAuthorityId: identitySchema,
  treeId: identitySchema,
};

export const preparedReceiptSchema = Schema.Struct({
  ...receiptIdentityFields,
  capability: Schema.Literal("exact_empty_proof"),
  phase: Schema.Literal("prepared"),
  preparedAt: monotonicSchema,
  stopped: Schema.Literal(true),
});

export const registrationReceiptSchema = Schema.Struct({
  ...receiptIdentityFields,
  nonce: hexDigestSchema,
  phase: Schema.Literal("registered"),
  registeredAt: monotonicSchema,
});

export const startedReceiptSchema = Schema.Struct({
  ...receiptIdentityFields,
  phase: Schema.Literal("started"),
  startedAt: monotonicSchema,
});

export const terminationReceiptSchema = Schema.Struct({
  ...receiptIdentityFields,
  phase: Schema.Literal("terminated"),
  terminatedAt: monotonicSchema,
});

export const emptyReceiptSchema = Schema.Struct({
  ...receiptIdentityFields,
  phase: Schema.Literal("empty"),
  populated: Schema.Literal(0),
  provenAt: monotonicSchema,
});

export const sessionEmptyReceiptSchema = Schema.Struct({
  ...receiptIdentityFields,
  phase: Schema.Literal("session_empty"),
  populated: Schema.Literal(0),
  provenAt: monotonicSchema,
});

export const rootCreationReceiptSchema = Schema.Struct({
  attestation: hexDigestSchema,
  authorityId: identitySchema,
  canonicalPath: artifactSchema,
  createdAt: monotonicSchema,
  deadline: monotonicSchema,
  device: monotonicSchema,
  inode: monotonicSchema,
  order: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  phase: Schema.Literal("root_created"),
  providerName: identitySchema,
  providerVersion: identitySchema,
  rootIdentity: hexDigestSchema,
  sessionAuthorityId: identitySchema,
  treeId: identitySchema,
});

export type BuiltSessionPreparedReceipt = typeof preparedReceiptSchema.Type;
export type BuiltSessionRegistrationReceipt =
  typeof registrationReceiptSchema.Type;
export type BuiltSessionStartedReceipt = typeof startedReceiptSchema.Type;
export type BuiltSessionTerminationReceipt =
  typeof terminationReceiptSchema.Type;
export type BuiltSessionEmptyReceipt = typeof emptyReceiptSchema.Type;
export type BuiltSessionSessionEmptyReceipt =
  typeof sessionEmptyReceiptSchema.Type;
export type BuiltSessionRootCreationReceipt =
  typeof rootCreationReceiptSchema.Type;

export type BuiltSessionLifecycleReceipt =
  | BuiltSessionEmptyReceipt
  | BuiltSessionPreparedReceipt
  | BuiltSessionRegistrationReceipt
  | BuiltSessionSessionEmptyReceipt
  | BuiltSessionStartedReceipt
  | BuiltSessionTerminationReceipt;

export type BuiltSessionReceiptExpectation = {
  readonly artifactIdentity: string;
  readonly authorityId: string;
  readonly boundaryId: string;
  readonly deadline: number;
  readonly invocationId: string;
  readonly now: number;
  readonly providerName: string;
  readonly providerVersion: string;
  readonly registrationDigest: string;
  readonly requestDigest: string;
  readonly rootIdentity: string;
  readonly sessionAuthorityId: string;
  readonly treeId: string;
};

export type BuiltSessionRequestDigestInput = {
  readonly cleanupReserveMilliseconds: number;
  readonly cliArguments: readonly string[];
  readonly environment: Record<string, string | undefined>;
  readonly maximumTotalMilliseconds: number;
  readonly maxOutputBytes: number;
  readonly ownerKind: BuiltSessionOwnerKind;
  readonly program: string;
  readonly stdin?: string;
};

const decodeOptions = { onExcessProperty: "error" } as const;
const shapeOf = (keys: readonly string[]) =>
  plainDataShape.record(
    Object.fromEntries(keys.map((key) => [key, undefined])),
  );
const receiptIdentityKeys = Object.keys(receiptIdentityFields);
const decoderForKeys = <TSchema extends Schema.Top>(
  schema: TSchema,
  keys: readonly string[],
) => {
  const shape = shapeOf(keys);
  const decode = Schema.decodeUnknownEffect(schema, decodeOptions);
  return (input: unknown) =>
    gateBoundedPlainData(input, shape).pipe(
      Effect.flatMap((plain) => decode(plain)),
    );
};
const decoder = <TSchema extends Schema.Top>(
  schema: TSchema,
  additionalKeys: readonly string[],
) => decoderForKeys(schema, [...receiptIdentityKeys, ...additionalKeys]);

export const decodePreparedReceipt = decoder(preparedReceiptSchema, [
  "capability",
  "phase",
  "preparedAt",
  "stopped",
]);
export const decodeRegistrationReceipt = decoder(registrationReceiptSchema, [
  "nonce",
  "phase",
  "registeredAt",
]);
export const decodeStartedReceipt = decoder(startedReceiptSchema, [
  "phase",
  "startedAt",
]);
export const decodeTerminationReceipt = decoder(terminationReceiptSchema, [
  "phase",
  "terminatedAt",
]);
export const decodeEmptyReceipt = decoder(emptyReceiptSchema, [
  "phase",
  "populated",
  "provenAt",
]);
export const decodeSessionEmptyReceipt = decoder(sessionEmptyReceiptSchema, [
  "phase",
  "populated",
  "provenAt",
]);
export const decodeRootCreationReceipt = decoderForKeys(
  rootCreationReceiptSchema,
  [
    "attestation",
    "authorityId",
    "canonicalPath",
    "createdAt",
    "deadline",
    "device",
    "inode",
    "order",
    "phase",
    "providerName",
    "providerVersion",
    "rootIdentity",
    "sessionAuthorityId",
    "treeId",
  ],
);

export const digestUtf8 = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

export const unboundRootIdentityDigest = digestUtf8("unbound");

export const unregisteredRegistrationDigest = digestUtf8("unregistered");

export const digestRootIdentity = (input: {
  readonly canonicalPath: string;
  readonly device: number;
  readonly inode: number;
}): string =>
  digestUtf8(
    `${String(input.device)}:${String(input.inode)}:${input.canonicalPath}`,
  );

export type BuiltSessionRequestIdentity = {
  readonly argumentBytes: number;
  readonly argumentCount: number;
  readonly argumentsDigest: string;
  readonly cleanupReserveMilliseconds: number;
  readonly environmentDigest: string;
  readonly environmentKeys: readonly string[];
  readonly maximumTotalMilliseconds: number;
  readonly maxOutputBytes: number;
  readonly ownerKind: BuiltSessionOwnerKind;
  readonly program: string;
  readonly requestDigest: string;
  readonly stdinBytes: number;
  readonly stdinDigest: string;
};

const environmentEntries = (
  environment: Record<string, string | undefined>,
): readonly (readonly [string, string])[] =>
  Object.keys(environment)
    .sort()
    .map((key) => {
      const value = environment[key];
      return [key, value === undefined ? "" : digestUtf8(value)] as const;
    });

export const digestInvocationRequest = (
  input: BuiltSessionRequestDigestInput,
): string => {
  const environmentDigest = digestUtf8(
    JSON.stringify(environmentEntries(input.environment)),
  );
  return digestUtf8(
    JSON.stringify({
      argumentsDigest: digestUtf8(JSON.stringify(input.cliArguments)),
      cleanupReserveMilliseconds: input.cleanupReserveMilliseconds,
      environmentDigest,
      maximumTotalMilliseconds: input.maximumTotalMilliseconds,
      maxOutputBytes: input.maxOutputBytes,
      ownerKind: input.ownerKind,
      program: input.program,
      stdinDigest: digestUtf8(input.stdin ?? ""),
    }),
  );
};

export const captureRequestIdentity = (
  input: BuiltSessionRequestDigestInput,
): BuiltSessionRequestIdentity => {
  const environmentKeys = Object.keys(input.environment).sort();
  const stdin = input.stdin ?? "";
  return {
    argumentBytes: input.cliArguments.reduce(
      (bytes, argument) => bytes + Buffer.byteLength(argument, "utf8"),
      0,
    ),
    argumentCount: input.cliArguments.length,
    argumentsDigest: digestUtf8(JSON.stringify(input.cliArguments)),
    cleanupReserveMilliseconds: input.cleanupReserveMilliseconds,
    environmentDigest: digestUtf8(
      JSON.stringify(environmentEntries(input.environment)),
    ),
    environmentKeys,
    maximumTotalMilliseconds: input.maximumTotalMilliseconds,
    maxOutputBytes: input.maxOutputBytes,
    ownerKind: input.ownerKind,
    program: input.program,
    requestDigest: digestInvocationRequest(input),
    stdinBytes: Buffer.byteLength(stdin, "utf8"),
    stdinDigest: digestUtf8(stdin),
  };
};

const receiptFailure = (message: string): BuiltSessionAuthorityFailure =>
  new BuiltSessionAuthorityFailure({
    message,
    reason: "cleanup_unknown",
  });

const identityMismatch = (field: string): BuiltSessionAuthorityFailure =>
  receiptFailure(
    `The ${field} on the lifecycle receipt did not match the authority record.`,
  );

const identityFields = [
  "artifactIdentity",
  "authorityId",
  "boundaryId",
  "invocationId",
  "providerName",
  "providerVersion",
  "registrationDigest",
  "requestDigest",
  "rootIdentity",
  "sessionAuthorityId",
  "treeId",
] as const;

const compareIdentity = (
  expected: BuiltSessionReceiptExpectation,
  receipt: BuiltSessionLifecycleReceipt,
): BuiltSessionAuthorityFailure | undefined => {
  const mismatched = identityFields.find(
    (field) => receipt[field] !== expected[field],
  );
  if (mismatched !== undefined) return identityMismatch(mismatched);
  if (receipt.deadline !== expected.deadline) {
    return receiptFailure(
      "The lifecycle receipt deadline did not match the public entry deadline.",
    );
  }
};

export const occurrenceTime = (
  receipt: BuiltSessionLifecycleReceipt | BuiltSessionRootCreationReceipt,
): number => {
  if (receipt.phase === "prepared") return receipt.preparedAt;
  if (receipt.phase === "registered") return receipt.registeredAt;
  if (receipt.phase === "started") return receipt.startedAt;
  if (receipt.phase === "terminated") return receipt.terminatedAt;
  if (receipt.phase === "root_created") return receipt.createdAt;
  return receipt.provenAt;
};

const rejectReceiptOrder = (
  decoded: BuiltSessionLifecycleReceipt,
  lastAcceptedOrder: number,
): BuiltSessionAuthorityFailure | undefined => {
  if (decoded.order <= lastAcceptedOrder) {
    return receiptFailure("The lifecycle receipt was replayed or stale.");
  }
  if (decoded.order !== lastAcceptedOrder + 1) {
    return receiptFailure("The lifecycle receipt arrived in the wrong order.");
  }
};

const rejectReceiptTime = (
  decoded: BuiltSessionLifecycleReceipt,
  lastAcceptedAt: number,
  now: number,
): BuiltSessionAuthorityFailure | undefined => {
  const at = occurrenceTime(decoded);
  if (at < lastAcceptedAt) {
    return receiptFailure("The lifecycle receipt timestamp moved backward.");
  }
  if (at > decoded.deadline || at > now) {
    return receiptFailure(
      "The lifecycle receipt was issued after the deadline.",
    );
  }
};

const rejectDecodedReceipt = (
  decoded: BuiltSessionLifecycleReceipt,
  input: {
    readonly expected: BuiltSessionReceiptExpectation;
    readonly lastAcceptedAt: number;
    readonly lastAcceptedOrder: number;
    readonly verifier: BuiltSessionReceiptVerifier;
  },
): BuiltSessionAuthorityFailure | undefined => {
  if (!input.verifier.verify(decoded, decoded.attestation)) {
    return receiptFailure(
      "The lifecycle receipt attestation is not authentic.",
    );
  }
  return (
    compareIdentity(input.expected, decoded) ??
    rejectReceiptOrder(decoded, input.lastAcceptedOrder) ??
    rejectReceiptTime(decoded, input.lastAcceptedAt, input.expected.now)
  );
};

export const acceptLifecycleReceipt = Effect.fn("BuiltSessionReceipt.accept")(
  function* <TReceipt extends BuiltSessionLifecycleReceipt>(input: {
    readonly decode: (
      value: unknown,
    ) => Effect.Effect<TReceipt, BuiltSessionDecoderError>;
    readonly expected: BuiltSessionReceiptExpectation;
    readonly lastAcceptedAt: number;
    readonly lastAcceptedOrder: number;
    readonly receipt: unknown;
    readonly verifier: BuiltSessionReceiptVerifier;
  }) {
    const decoded = yield* input
      .decode(input.receipt)
      .pipe(
        Effect.mapError(() =>
          receiptFailure("The lifecycle receipt failed schema validation."),
        ),
      );
    const rejected = rejectDecodedReceipt(decoded, input);
    return rejected === undefined ? decoded : yield* Effect.fail(rejected);
  },
);
