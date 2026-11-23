import { MAIA_PROTOCOL_VERSION, type MaiaTransport } from "@maiaos/sdk";

/** What the scripted Node answers one request with. */
export type Reply =
  /** The Node refuses the request with this protocol error code, its message and whether a retry can succeed. */
  | {
      readonly message?: string;
      readonly refusal: string;
      readonly retryable?: true;
    }
  /** The Node answers with this result. */
  | { readonly result: object }
  /** The Node never answers: the transport itself fails. */
  | { readonly silence: true };

/** One request the scripted Node received. */
export type ScriptedRequest = {
  readonly messageId: string;
  readonly method: string;
  readonly parameters: unknown;
};

/** A transport whose answers a test scripts, and what it received in order. */
export type ScriptedTransport = {
  /** The method of each request, in order. */
  readonly calls: string[];
  /** Each request with its parameters, in order. */
  readonly requests: ScriptedRequest[];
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
          message: reply.message ?? reply.refusal,
          retryable: reply.retryable === true,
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
  const requests: ScriptedRequest[] = [];
  return {
    calls,
    requests,
    transport: {
      request: (envelope) => {
        const method = String(field(envelope.payload, "method"));
        const parameters = field(envelope.payload, "parameters");
        calls.push(method);
        requests.push({ messageId: envelope.messageId, method, parameters });
        const reply = answer(method, parameters);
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

/**
 * What a test says one method answers: the same reply to every call, one reply
 * per call (the last repeats), or a function of the parameters and the call's
 * number, counted from 0.
 */
export type MethodScript =
  ((parameters: unknown, call: number) => Reply) | readonly Reply[] | Reply;

/** The methods a test scripts, by name. */
export type Script = Readonly<Record<string, MethodScript>>;

/** The answer of a Node that does not know the method, as a Node without the operation gives it. */
const UNSUPPORTED: Reply = { refusal: "unsupported_method" };

const isSequence = (script: MethodScript): script is readonly Reply[] =>
  Array.isArray(script);

/**
 * The answers of a scripted Node: a method named in `script` answers as
 * scripted, any other goes to `otherwise`, and a Node that does not know the
 * method refuses it as `unsupported_method`. Script any method by name, whether
 * or not this SDK has a typed call for it yet: pass the result to
 * `scriptedTransport` or `scriptedReads`.
 */
export const answerWith = (
  script: Script,
  otherwise: (method: string, parameters: unknown) => Reply = () => UNSUPPORTED,
): ((method: string, parameters: unknown) => Reply) => {
  const seen = new Map<string, number>();
  return (method, parameters) => {
    const scripted = script[method];
    if (scripted === undefined) return otherwise(method, parameters);
    const call = seen.get(method) ?? 0;
    seen.set(method, call + 1);
    if (typeof scripted === "function") return scripted(parameters, call);
    if (isSequence(scripted))
      return scripted[call] ?? scripted.at(-1) ?? UNSUPPORTED;
    return scripted;
  };
};
