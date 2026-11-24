import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import {
  createRuntimeSchema,
  type InferRuntimeSchema,
  type RuntimeParser,
  type RuntimeSchema,
} from "../runtime-schema/index.js";

import {
  protocolEnvelopeEffectSchema,
  protocolErrorCodeEffectSchema,
  protocolErrorEffectSchema,
  protocolErrorEnvelopeEffectSchema,
  protocolIdentifierEffectSchema,
  protocolMessageKindEffectSchema,
  protocolRequestEnvelopeEffectSchema,
  protocolSuccessEnvelopeEffectSchema,
  protocolVersionEffectSchema,
} from "./effect-schema.js";
import { MAIA_SUPPORTED_PROTOCOL_VERSIONS } from "./policy.js";

export const protocolVersionSchema = makeEffectRuntimeSchema(
  protocolVersionEffectSchema,
);

export type ProtocolVersion = InferRuntimeSchema<typeof protocolVersionSchema>;

export const protocolIdentifierSchema = makeEffectRuntimeSchema(
  protocolIdentifierEffectSchema,
);

export type ProtocolIdentifier = InferRuntimeSchema<
  typeof protocolIdentifierSchema
>;

export const protocolMessageKindSchema = makeEffectRuntimeSchema(
  protocolMessageKindEffectSchema,
);

export type ProtocolMessageKind = InferRuntimeSchema<
  typeof protocolMessageKindSchema
>;

export type ProtocolEnvelope<TPayload> = {
  readonly correlationId?: ProtocolIdentifier;
  readonly kind: ProtocolMessageKind;
  readonly messageId: ProtocolIdentifier;
  readonly payload: TPayload;
  readonly protocolVersion: ProtocolVersion;
};

export type ProtocolRequestEnvelope<TPayload> = Omit<
  ProtocolEnvelope<TPayload>,
  "kind"
> & { readonly kind: "request" };

type ProtocolSuccessEnvelope<TResult> = Omit<
  ProtocolEnvelope<unknown>,
  "kind" | "payload"
> & {
  readonly kind: "response";
  readonly payload: {
    readonly ok: true;
    readonly result: TResult;
  };
};

const protocolEnvelopeSchema = makeEffectRuntimeSchema(
  protocolEnvelopeEffectSchema,
);

const requestEnvelopeSchema = makeEffectRuntimeSchema(
  protocolRequestEnvelopeEffectSchema,
);

const successEnvelopeSchema = makeEffectRuntimeSchema(
  protocolSuccessEnvelopeEffectSchema,
);

export const createProtocolEnvelopeSchema = <TPayload>(
  payloadSchema: RuntimeParser<TPayload>,
): RuntimeSchema<ProtocolEnvelope<TPayload>> =>
  createRuntimeSchema((input) => {
    const envelope = protocolEnvelopeSchema.parse(input);
    return {
      ...envelope,
      payload: payloadSchema.parse(envelope.payload),
    };
  });

export const createRequestEnvelopeSchema = <TPayload>(
  payloadSchema: RuntimeParser<TPayload>,
): RuntimeSchema<ProtocolRequestEnvelope<TPayload>> =>
  createRuntimeSchema((input) => {
    const envelope = requestEnvelopeSchema.parse(input);
    return {
      ...envelope,
      payload: payloadSchema.parse(envelope.payload),
    };
  });

const unknownRuntimeSchema = createRuntimeSchema((input: unknown) => input);

export const protocolRequestEnvelopeSchema =
  createRequestEnvelopeSchema(unknownRuntimeSchema);

export const createSuccessEnvelopeSchema = <TResult>(
  resultSchema: RuntimeParser<TResult>,
): RuntimeSchema<ProtocolSuccessEnvelope<TResult>> =>
  createRuntimeSchema((input) => {
    const envelope = successEnvelopeSchema.parse(input);
    return {
      ...envelope,
      payload: {
        ...envelope.payload,
        result: resultSchema.parse(envelope.payload.result),
      },
    };
  });

export const protocolSuccessEnvelopeSchema =
  createSuccessEnvelopeSchema(unknownRuntimeSchema);

export const protocolErrorCodeSchema = makeEffectRuntimeSchema(
  protocolErrorCodeEffectSchema,
);

export const protocolErrorSchema = makeEffectRuntimeSchema(
  protocolErrorEffectSchema,
);

export type ProtocolError = InferRuntimeSchema<typeof protocolErrorSchema>;

export const protocolErrorEnvelopeSchema = makeEffectRuntimeSchema(
  protocolErrorEnvelopeEffectSchema,
);

export type ProtocolIncompatibility = {
  readonly claimed: string;
  /** What to tell the person: both versions and to update the older side. */
  readonly message: string;
  /** The refused request's message ID, when well formed, to correlate the refusal. */
  readonly messageId?: ProtocolIdentifier;
};

const PROTOCOL_VERSION_CLAIM =
  /^maia\.protocol\/[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/u;

/**
 * Whether a request body claims a protocol version outside `supported`. A
 * body that claims no well-formed version is not a version mismatch: the
 * request schema rejects it as an invalid frame.
 */
export const protocolIncompatibility = (
  body: unknown,
  supported: readonly string[] = MAIA_SUPPORTED_PROTOCOL_VERSIONS,
): ProtocolIncompatibility | undefined => {
  if (typeof body !== "object" || body === null) return undefined;
  const claimed: unknown = Reflect.get(body, "protocolVersion");
  if (
    typeof claimed !== "string" ||
    !PROTOCOL_VERSION_CLAIM.test(claimed) ||
    supported.includes(claimed)
  )
    return undefined;
  const messageId = protocolIdentifierSchema.safeParse(
    Reflect.get(body, "messageId"),
  );
  return {
    claimed,
    ...(messageId.success ? { messageId: messageId.data } : {}),
    message: `This client speaks protocol ${claimed} but this Node serves ${supported.join(", ")}. Update Maia on whichever side is older, the client or the Node, then retry.`,
  };
};

/**
 * The version a request body claims when `supported` serves it, otherwise
 * `undefined`: no well-formed claim, or one outside the window. A Node answers
 * such a request in this version, so a client on an older supported build
 * can still read the answer.
 */
export const servedProtocolVersion = (
  body: unknown,
  supported: readonly string[] = MAIA_SUPPORTED_PROTOCOL_VERSIONS,
): string | undefined => {
  if (typeof body !== "object" || body === null) return undefined;
  const claimed: unknown = Reflect.get(body, "protocolVersion");
  return typeof claimed === "string" && supported.includes(claimed)
    ? claimed
    : undefined;
};

export {
  MAIA_PROTOCOL_VERSION,
  MAIA_SUPPORTED_PROTOCOL_VERSIONS,
  PROTOCOL_INCOMPATIBLE_ERROR_CODE,
} from "./policy.js";
