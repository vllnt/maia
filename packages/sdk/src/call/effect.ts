import {
  localNodeRequestPayloadSchema,
  type LocalNodeSuccessResult,
  localNodeSuccessResultSchema,
} from "@maiaos/protocol";
import { MAIA_FEATURE_OPERATIONS } from "@maiaos/protocol/feature-registry";
import * as Effect from "effect/Effect";

import {
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type {
  LocalNodeCallMethod,
  LocalNodeCallResult,
  LocalNodeEffectCallClient,
} from "./call.js";

/** The idempotency of each call-bound operation, read from its descriptor. */
const CALL_IDEMPOTENCY: ReadonlyMap<string, string> = new Map(
  MAIA_FEATURE_OPERATIONS.flatMap(({ method, policy, sdk }) =>
    sdk.operation === "call" ? [[method, policy.idempotency] as const] : [],
  ),
);

const isCallResult = <TMethod extends LocalNodeCallMethod>(
  result: LocalNodeSuccessResult,
  method: TMethod,
): result is LocalNodeCallResult<TMethod> => result.method === method;

const commandIdOf = (value: unknown): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, "commandId")
    : undefined;

/**
 * The Node answered this operation and, for a command, under the command ID
 * the caller sent: its receipt echoes it.
 */
const parseCallResult = <TMethod extends LocalNodeCallMethod>(
  method: TMethod,
  parameters: unknown,
  value: unknown,
): LocalNodeCallResult<TMethod> => {
  const result = localNodeSuccessResultSchema.parse(value);
  const commandId = commandIdOf(parameters);
  const receipt: unknown = Reflect.get(result, "receipt");
  if (
    isCallResult(result, method) &&
    (commandId === undefined || commandIdOf(receipt) === commandId)
  )
    return result;
  throw new MaiaClientError(
    "invalid_response",
    `The ${method} response did not match the request.`,
  );
};

const invalidCall = (method: string, cause?: unknown) =>
  new MaiaClientError(
    "invalid_request",
    `The Maia request for ${method} failed runtime validation.`,
    { cause },
  );

/**
 * The typed call over a requester: the protocol validates the request and
 * the result, and a command-ID operation is a verified mutation, so an
 * unconfirmed answer reports `outcome_unknown`.
 */
export const makeCallOperation = <TError>(
  request: LocalNodeEffectRequester<TError>,
): LocalNodeEffectCallClient<MaiaClientError | TError> => ({
  call: (method, parameters, options) => {
    const idempotency = CALL_IDEMPOTENCY.get(method);
    const payload = localNodeRequestPayloadSchema.safeParse({
      method,
      parameters,
    });
    if (!payload.success)
      return Effect.fail(invalidCall(method, payload.error));
    if (idempotency === undefined) return Effect.fail(invalidCall(method));
    const effect = request(
      payload.data,
      { parse: (value) => parseCallResult(method, parameters, value) },
      options,
    );
    return idempotency === "command-id"
      ? verifiedMutation(effect, options)
      : effect;
  },
});
