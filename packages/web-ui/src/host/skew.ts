import { type MaiaTransport, protocolErrorEnvelopeSchema } from "@maiaos/sdk";

/** The Node's protocol code for a client whose protocol version it no longer serves. */
const PROTOCOL_SKEW_CODE = "protocol_incompatible";

const refusesVersion = (reply: unknown): boolean => {
  const refusal = protocolErrorEnvelopeSchema.safeParse(reply);
  return (
    refusal.success && refusal.data.payload.error.code === PROTOCOL_SKEW_CODE
  );
};

/**
 * The transport with one watch on its replies: `onSkew` runs when the Node
 * refuses this client's protocol version, whichever read it refuses. The reply
 * still reaches the SDK, which fails the request as before.
 */
export const watchSkew = (
  transport: MaiaTransport,
  onSkew: () => void,
): MaiaTransport => ({
  request: (envelope, options) =>
    transport.request(envelope, options).then((reply) => {
      if (refusesVersion(reply)) onSkew();
      return reply;
    }),
});
