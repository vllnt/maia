import { MAIA_PROTOCOL_VERSION, type MaiaTransport } from "@maiaos/sdk";

/** What the scripted Node answers one request with. */
export type Reply =
  /** The Node refuses the request with this protocol error code. */
  | { readonly refusal: string }
  /** The Node answers with this result. */
  | { readonly result: object }
  /** The Node never answers: the transport itself fails. */
  | { readonly silence: true };

/** A transport whose answers a test scripts, and the methods it received in order. */
export type ScriptedTransport = {
  readonly calls: string[];
  readonly transport: MaiaTransport;
};

const field = (value: unknown, name: string): unknown =>
  value !== null && typeof value === "object"
    ? Reflect.get(value, name)
    : undefined;

const payloadOf = (reply: Exclude<Reply, { silence: true }>) =>
  "refusal" in reply
    ? {
        error: {
          code: reply.refusal,
          message: reply.refusal,
          retryable: false,
        },
        ok: false,
      }
    : { ok: true, result: reply.result };

/**
 * The real SDK client runs over this transport, so request validation,
 * correlation, response decoding and error classification run as in production.
 */
export const scriptedTransport = (
  answer: (method: string, parameters: unknown) => Reply,
): ScriptedTransport => {
  const calls: string[] = [];
  return {
    calls,
    transport: {
      request: (envelope) => {
        const method = String(field(envelope.payload, "method"));
        calls.push(method);
        const reply = answer(method, field(envelope.payload, "parameters"));
        if ("silence" in reply)
          return Promise.reject(new Error("The scripted Node did not answer."));
        return Promise.resolve({
          correlationId: envelope.messageId,
          kind: "response",
          messageId: `response_${envelope.messageId}`,
          payload: payloadOf(reply),
          protocolVersion: MAIA_PROTOCOL_VERSION,
        });
      },
    },
  };
};
