import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import {
  createRuntimeSchema,
  type InferRuntimeSchema,
  type RuntimeParser,
  type RuntimeSchema,
} from "../runtime-schema/index.js";

import {
  failureDetailEffectSchema,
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

/** Why a Session or a turn failed: a protocol error code and a message Maia wrote. */
export const failureDetailSchema = makeEffectRuntimeSchema(
  failureDetailEffectSchema,
);

export type FailureDetail = InferRuntimeSchema<typeof failureDetailSchema>;

export const protocolErrorEnvelopeSchema = makeEffectRuntimeSchema(
  protocolErrorEnvelopeEffectSchema,
);

export { MAIA_PROTOCOL_VERSION } from "./policy.js";
