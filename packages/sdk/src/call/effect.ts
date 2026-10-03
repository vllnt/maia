import {
  localNodeRequestPayloadSchema,
  type LocalNodeSuccessResult,
  localNodeSuccessResultSchema,
} from "@maiaos/protocol";
import * as Effect from "effect/Effect";

import {
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import {
  LOCAL_NODE_CALL_COMMAND_METHODS,
  LOCAL_NODE_CALL_METHODS,
  type LocalNodeCallMethod,
  type LocalNodeCallResult,
  type LocalNodeEffectCallClient,
} from "./call.js";

const isCallResult = <TMethod extends LocalNodeCallMethod>(
  result: LocalNodeSuccessResult,
  method: TMethod,
): result is LocalNodeCallResult<TMethod> => result.method === method;

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

/**
 * A command's receipt echoes the command ID sent and targets the resource
 * the request named (`sessionId` for a `session` target); a command whose
 * receipt names no such target fails closed.
 */
const receiptMatches = (parameters: unknown, receipt: unknown): boolean => {
  const commandId = field(parameters, "commandId");
  if (commandId === undefined) return true;
  const target = field(receipt, "target");
  const type = field(target, "type");
  const named =
    typeof type === "string" ? field(parameters, `${type}Id`) : undefined;
  return (
    field(receipt, "commandId") === commandId &&
    typeof named === "string" &&
    field(target, "id") === named
  );
};

/** The Node answered this operation, and a command's receipt matches the request. */
const parseCallResult = <TMethod extends LocalNodeCallMethod>(
  method: TMethod,
  parameters: unknown,
  value: unknown,
): LocalNodeCallResult<TMethod> => {
  const result = localNodeSuccessResultSchema.parse(value);
  if (
    isCallResult(result, method) &&
    receiptMatches(parameters, field(result, "receipt"))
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
    const payload = localNodeRequestPayloadSchema.safeParse({
      method,
      parameters,
    });
    if (!payload.success)
      return Effect.fail(invalidCall(method, payload.error));
    if (!LOCAL_NODE_CALL_METHODS.includes(method))
      return Effect.fail(invalidCall(method));
    const effect = request(
      payload.data,
      { parse: (value) => parseCallResult(method, parameters, value) },
      options,
    );
    return (LOCAL_NODE_CALL_COMMAND_METHODS as readonly string[]).includes(
      method,
    )
      ? verifiedMutation(effect, options)
      : effect;
  },
});
