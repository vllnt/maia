import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";
import type { MaiaRegisteredFeatureOperation } from "@maiaos/protocol/feature-registry";
import type * as Effect from "effect/Effect";

import type { LocalNodeRequestOptions } from "../request/index.js";

/**
 * The operations whose feature descriptor binds the typed call
 * (`sdk.operation` is `"call"`): a new operation reaches clients with no
 * SDK method of its own.
 */
export type LocalNodeCallMethod = Extract<
  MaiaRegisteredFeatureOperation,
  { readonly sdk: { readonly operation: "call" } }
>["method"];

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
