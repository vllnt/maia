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

/** A call-bound operation the generated table lacks. */
type MissingCallEntry = Exclude<
  LocalNodeCallMethod,
  (typeof CALL_BOUND_OPERATIONS)[number][0]
>;

/**
 * The table's type when it holds every call-bound operation; otherwise a type
 * the table never matches, whose `missing` names the operations it lacks.
 */
type CompleteCallTable = [MissingCallEntry] extends [never]
  ? readonly LocalNodeCallEntry[]
  : { readonly missing: MissingCallEntry };

/**
 * Each call-bound operation and its idempotency, in registry order.
 * `pnpm pins:write` generates the table from the feature registry, so a client
 * bundles it and not the descriptors. Every compile rejects an extra,
 * different or missing entry, and the SDK build rejects a stale table.
 */
export const LOCAL_NODE_CALL_ENTRIES: typeof CALL_BOUND_OPERATIONS =
  CALL_BOUND_OPERATIONS satisfies CompleteCallTable;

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
