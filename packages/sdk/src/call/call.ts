import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";
import type { MaiaRegisteredFeatureOperation } from "@maiaos/protocol/feature-registry";
import type * as Effect from "effect/Effect";

import type { LocalNodeRequestOptions } from "../request/index.js";

import { CALL_BOUND_OPERATIONS } from "./bound-operations.js";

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

type LocalNodeCallEntry = {
  readonly [
    TOperation in CallBoundOperation as TOperation["method"]
  ]: readonly [TOperation["method"], TOperation["policy"]["idempotency"]];
}[LocalNodeCallMethod];

/**
 * Each call-bound operation and its idempotency, in registry order. The SDK
 * build generates the table from the feature registry, so a client bundles it
 * and not the descriptors; TypeScript rejects an extra or different entry and
 * the build rejects a missing or stale one.
 */
export const LOCAL_NODE_CALL_ENTRIES: typeof CALL_BOUND_OPERATIONS =
  CALL_BOUND_OPERATIONS satisfies readonly LocalNodeCallEntry[];

/** Every call-bound operation, in registry order. */
export const LOCAL_NODE_CALL_METHODS: readonly LocalNodeCallMethod[] =
  LOCAL_NODE_CALL_ENTRIES.map(([method]) => method);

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
