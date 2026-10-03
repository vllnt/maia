import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";
import {
  MAIA_FEATURE_OPERATIONS,
  type MaiaRegisteredFeatureOperation,
} from "@maiaos/protocol/feature-registry";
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

/** Every call-bound operation, in registry order. */
export const LOCAL_NODE_CALL_METHODS: readonly LocalNodeCallMethod[] =
  MAIA_FEATURE_OPERATIONS.filter(
    (operation): operation is CallBoundOperation =>
      operation.sdk.operation === "call",
  ).map(({ method }) => method);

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
