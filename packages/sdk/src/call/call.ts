import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";
import type { MaiaRegisteredFeatureOperation } from "@maiaos/protocol/feature-registry";
import type * as Effect from "effect/Effect";

import type { LocalNodeRequestOptions } from "../request/index.js";

type CallBoundOperation = Extract<
  MaiaRegisteredFeatureOperation,
  { readonly sdk: { readonly operation: "call" } }
>;

/**
 * The operations whose feature descriptor binds the typed call
 * (`sdk.operation` is `"call"`): a new operation reaches clients with no
 * SDK method of its own.
 */
export type LocalNodeCallMethod = CallBoundOperation["method"];

/** The call-bound operations whose descriptors take a command ID. */
type LocalNodeCallCommandMethod = Extract<
  CallBoundOperation,
  { readonly policy: { readonly idempotency: "command-id" } }
>["method"];

/** A list's type when it names every `TMember`, else `never`. */
type CompleteList<TList extends readonly TMember[], TMember> = [
  TMember,
] extends [TList[number]]
  ? readonly TMember[]
  : never;

/*
 * Static lists, so a client does not bundle the feature descriptors:
 * `satisfies` rejects a method the descriptors do not bind and the list
 * type rejects a missing one.
 */
const CALL_METHODS = [
  "session.rename",
  "reference.resolve",
] as const satisfies readonly LocalNodeCallMethod[];
const CALL_COMMAND_METHODS = [
  "session.rename",
] as const satisfies readonly LocalNodeCallCommandMethod[];

/** Every call-bound operation, in registry order. */
export const LOCAL_NODE_CALL_METHODS: CompleteList<
  typeof CALL_METHODS,
  LocalNodeCallMethod
> = CALL_METHODS;

/** The call-bound commands: a call to one is a verified mutation. */
export const LOCAL_NODE_CALL_COMMAND_METHODS: CompleteList<
  typeof CALL_COMMAND_METHODS,
  LocalNodeCallCommandMethod
> = CALL_COMMAND_METHODS;

export type LocalNodeCallParameters<TMethod extends LocalNodeCallMethod> =
  Extract<LocalNodeRequestPayload, { readonly method: TMethod }>["parameters"];

export type LocalNodeCallResult<TMethod extends LocalNodeCallMethod> = Extract<
  LocalNodeSuccessResult,
  { readonly method: TMethod }
>;

/** One typed call of a descriptor-bound operation. */
export type LocalNodeCallClient = {
  readonly call: <TMethod extends LocalNodeCallMethod>(
    method: TMethod,
    parameters: LocalNodeCallParameters<TMethod>,
    options: LocalNodeRequestOptions,
  ) => Promise<LocalNodeCallResult<TMethod>>;
};

/** The Effect form of the typed call; `TError` is the requester's failure. */
export type LocalNodeEffectCallClient<TError> = {
  readonly call: <TMethod extends LocalNodeCallMethod>(
    method: TMethod,
    parameters: LocalNodeCallParameters<TMethod>,
    options: LocalNodeRequestOptions,
  ) => Effect.Effect<LocalNodeCallResult<TMethod>, TError>;
};
