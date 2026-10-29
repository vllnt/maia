import * as Schema from "effect/Schema";

import {
  MAX_NODE_API_BODY_BYTES,
  NODE_API_COORDINATOR_PRINCIPAL,
} from "../local-node/node-api/index.js";

/**
 * The SSH stdio bridge carries the Node API's own request and response
 * envelopes, one JSON object per line, between a client and
 * `maia-node bridge` on the Node's host. The bridge adds a ready handshake
 * and transport failures and never rewrites an envelope. A request frame
 * marked `coordinator` reaches the Node with the coordinator mark beside the
 * host's bearer, as on loopback: the mark narrows that authority to the
 * coordinator tool operations and never widens it.
 */
export const BRIDGE_PROTOCOL = "maia.node.stdio/v1";

/** One envelope plus the frame wrapper. */
export const MAX_BRIDGE_FRAME_BYTES = MAX_NODE_API_BODY_BYTES + 64 * 1024;

/** The same admission limit as the loopback HTTP transport behind it. */
export const MAX_BRIDGE_IN_FLIGHT = 8;

const messageIdSchema = Schema.String.check(Schema.isBetweenLength(1, 256));
const objectSchema = Schema.Record(Schema.String, Schema.Unknown);

const envelopeWith = (field: "correlationId" | "messageId") =>
  objectSchema.check(
    Schema.makeFilter(
      (value) => {
        const identifier = value[field];
        return (
          typeof identifier === "string" &&
          identifier.length > 0 &&
          identifier.length <= 256
        );
      },
      { expected: `an envelope with a ${field}` },
    ),
  );

export const bridgeRequestFrameEffectSchema = Schema.Struct({
  envelope: envelopeWith("messageId"),
  principal: Schema.optional(Schema.Literal(NODE_API_COORDINATOR_PRINCIPAL)),
  type: Schema.Literal("request"),
});

/**
 * A maia-node version Maia builds: the numbers of a local build (`0.0.0`) or a
 * stable release, with the `-nightly.YYYYMMDD.N` or `-canary.N` the release
 * pipeline adds. A client prints it, so no other text passes.
 */
const bridgeVersionSchema = Schema.String.check(
  Schema.isPattern(
    /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-nightly\.\d{8}\.\d{1,6}|-canary\.\d{1,6})?$/u,
  ),
);

export const bridgeReadyFrameEffectSchema = Schema.Struct({
  protocol: Schema.Literal(BRIDGE_PROTOCOL),
  status: objectSchema,
  type: Schema.Literal("ready"),
  version: bridgeVersionSchema,
});

export const bridgeUnavailableFrameEffectSchema = Schema.Struct({
  message: Schema.String.check(Schema.isMaxLength(1024)),
  protocol: Schema.Literal(BRIDGE_PROTOCOL),
  reason: Schema.Literals(["credential_unavailable", "node_unavailable"]),
  type: Schema.Literal("unavailable"),
});

export const bridgeResponseFrameEffectSchema = Schema.Struct({
  envelope: envelopeWith("correlationId"),
  type: Schema.Literal("response"),
});

export const bridgeFailureFrameEffectSchema = Schema.Struct({
  code: Schema.String.check(Schema.isPattern(/^[a-z][a-z_]{0,63}$/u)),
  message: Schema.String.check(Schema.isMaxLength(1024)),
  messageId: messageIdSchema,
  remoteError: Schema.optional(objectSchema),
  type: Schema.Literal("failure"),
});

export const bridgeServerFrameEffectSchema = Schema.Union([
  bridgeReadyFrameEffectSchema,
  bridgeUnavailableFrameEffectSchema,
  bridgeResponseFrameEffectSchema,
  bridgeFailureFrameEffectSchema,
]);
