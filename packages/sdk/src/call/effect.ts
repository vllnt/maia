import {
  BROWSER_AGGREGATE_TYPE,
  EDITOR_AGGREGATE_TYPE,
  localNodeRequestPayloadSchema,
  type LocalNodeSuccessResult,
  localNodeSuccessResultSchema,
  PULL_REQUEST_TARGET_TYPE,
  pullRequestTargetId,
  SESSION_BACKGROUND_TARGET_TYPE,
  SESSION_CHILD_TARGET_TYPE,
  SESSION_GOAL_TARGET_TYPE,
  SESSION_SPAWN_CAPS_TARGET,
} from "@maiaos/protocol";
import * as Effect from "effect/Effect";

import {
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { invalidRequestError, MaiaClientError } from "../request/index.js";

import {
  LOCAL_NODE_CALL_ENTRIES,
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

/** The pull request a merge names by repository and number. */
const pullRequestOf = (parameters: unknown): unknown => {
  const repository = field(parameters, "repository");
  const number = field(parameters, "number");
  return typeof repository === "string" && typeof number === "number"
    ? pullRequestTargetId(repository, number)
    : undefined;
};

/** The one target of a Node-wide stream, which a request names by its method alone, the child a supervision record names (D-SPAWN), the goal of the Session a pause names (D-364), the background jobs of the Session a mark or stop names, or the pull request a merge names. */
const namedTargetId = (type: string, parameters: unknown): unknown => {
  if (type === SESSION_SPAWN_CAPS_TARGET.type)
    return SESSION_SPAWN_CAPS_TARGET.id;
  if (type === PULL_REQUEST_TARGET_TYPE) return pullRequestOf(parameters);
  if (
    type === SESSION_GOAL_TARGET_TYPE ||
    type === SESSION_BACKGROUND_TARGET_TYPE
  )
    return field(parameters, "sessionId");
  return type === SESSION_CHILD_TARGET_TYPE
    ? field(parameters, "childSessionId")
    : undefined;
};

/**
 * The resource a receipt has to target: the one the request named
 * (`sessionId` for a `session` target), the one target of a Node-wide stream,
 * the child a record names, or, when it belongs to another operation, the
 * resource the result carries. A `browser` receipt targets the Session the
 * request named, or the one the Node answered for when a Session's own
 * credential named none. An `editor` receipt targets the Session or the
 * Project whose folder the request opened.
 */
const expectedTargetId = (input: {
  readonly method: string;
  readonly parameters: unknown;
  readonly receipt: unknown;
  readonly result: unknown;
  readonly type: string;
}): unknown => {
  const { method, parameters, receipt, result, type } = input;
  if (type === BROWSER_AGGREGATE_TYPE)
    return field(parameters, "sessionId") ?? field(result, "sessionId");
  if (type === EDITOR_AGGREGATE_TYPE)
    return field(parameters, "sessionId") ?? field(parameters, "projectId");
  return field(receipt, "method") === method
    ? (field(parameters, `${type}Id`) ?? namedTargetId(type, parameters))
    : field(field(result, type), "id");
};

/**
 * A command's receipt echoes the command ID sent and targets the expected
 * resource. A result whose schema lets it carry no receipt is a preview,
 * which echoes the command ID instead. Otherwise it fails closed.
 */
const receiptMatches = (
  method: string,
  parameters: unknown,
  result: unknown,
): boolean => {
  const commandId = field(parameters, "commandId");
  if (commandId === undefined) return true;
  const receipt = field(result, "receipt");
  if (receipt === undefined) return field(result, "commandId") === commandId;
  const target = field(receipt, "target");
  const type = field(target, "type");
  if (typeof type !== "string") return false;
  const expected = expectedTargetId({
    method,
    parameters,
    receipt,
    result,
    type,
  });
  return (
    field(receipt, "commandId") === commandId &&
    typeof expected === "string" &&
    field(target, "id") === expected
  );
};

type CallRequest<TMethod extends LocalNodeCallMethod> = {
  readonly idempotency: "command-id" | "none" | "scope-and-tool-call-id";
  readonly method: TMethod;
  readonly parameters: unknown;
};

/** The Node answered this operation, and a command's receipt matches the request. A preview names its command and carries no receipt, so a command-ID operation checks one. */
const parseCallResult = <TMethod extends LocalNodeCallMethod>(
  { idempotency, method, parameters }: CallRequest<TMethod>,
  value: unknown,
): LocalNodeCallResult<TMethod> => {
  const result = localNodeSuccessResultSchema.parse(value);
  if (
    isCallResult(result, method) &&
    (idempotency !== "command-id" || receiptMatches(method, parameters, result))
  )
    return result;
  throw new MaiaClientError(
    "invalid_response",
    `The ${method} response did not match the request.`,
  );
};

const invalidCall = (method: string, cause?: unknown) =>
  invalidRequestError(`The Maia request for ${method}`, cause);

/**
 * The typed call over a requester: the protocol validates the request and
 * the result, and a command-ID operation is a verified mutation, so an
 * unconfirmed answer reports `outcome_unknown`.
 */
export const makeCallOperation = <TError>(
  request: LocalNodeEffectRequester<TError>,
): LocalNodeEffectCallClient<MaiaClientError | TError> => ({
  call: (method, parameters, options) => {
    const idempotency = LOCAL_NODE_CALL_ENTRIES.find(
      ([bound]) => bound === method,
    )?.[1];
    const payload = localNodeRequestPayloadSchema.safeParse({
      method,
      parameters,
    });
    if (!payload.success)
      return Effect.fail(invalidCall(method, payload.error));
    if (idempotency === undefined) return Effect.fail(invalidCall(method));
    const effect = request(
      payload.data,
      {
        parse: (value) =>
          parseCallResult({ idempotency, method, parameters }, value),
      },
      options,
    );
    return idempotency === "command-id"
      ? verifiedMutation(effect, options)
      : effect;
  },
});
