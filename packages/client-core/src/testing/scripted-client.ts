import {
  createLocalNodeClient,
  type LocalNodeClient,
  MAIA_PROTOCOL_VERSION,
} from "@maiaos/sdk";
import { Effect } from "effect";

/** One request as the transport received it, after SDK validation. */
export type ScriptedRequest = {
  readonly messageId: string;
  readonly method: string;
  readonly parameters: unknown;
  readonly signal?: AbortSignal;
};

/**
 * The Node's answer to one request: the protocol result on success, the
 * transport failure on failure. Interrupting the request's signal interrupts
 * the answer.
 */
export type ScriptedAnswer = (
  request: ScriptedRequest,
) => Effect.Effect<unknown, unknown>;

const field = (value: unknown, name: string): unknown =>
  value !== null && typeof value === "object"
    ? Reflect.get(value, name)
    : undefined;

const scriptedRequest = (
  envelope: { readonly messageId: string; readonly payload: unknown },
  signal: AbortSignal | undefined,
): ScriptedRequest => {
  const method = field(envelope.payload, "method");
  if (typeof method !== "string")
    throw new TypeError("The SDK sent a request without a method.");
  return {
    messageId: envelope.messageId,
    method,
    parameters: field(envelope.payload, "parameters"),
    ...(signal === undefined ? {} : { signal }),
  };
};

const success = (correlationId: string, result: unknown) => ({
  correlationId,
  kind: "response",
  messageId: `response_${correlationId}`,
  payload: { ok: true, result },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

/**
 * The real SDK client over a scripted protocol transport, so request
 * validation, correlation, response decoding and error normalization run
 * as in production.
 */
export const scriptedClient = (answer: ScriptedAnswer): LocalNodeClient =>
  createLocalNodeClient({
    request: (envelope, options) =>
      Effect.runPromise(
        Effect.suspend(() =>
          answer(scriptedRequest(envelope, options?.signal)),
        ).pipe(Effect.map((result) => success(envelope.messageId, result))),
        { signal: options?.signal },
      ),
  });

/** Answers every request with `result`, whatever its method. */
export const answerWith =
  (result: unknown): ScriptedAnswer =>
  () =>
    Effect.succeed(result);
