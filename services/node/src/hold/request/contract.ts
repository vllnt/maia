import {
  type LocalNodeRequestPayload,
  localNodeRequestPayloadSchema,
  type LocalNodeSuccessResult,
  localNodeSuccessResultSchema,
} from "@maiaos/protocol";
import type { Effect } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

export type HoldRequest = Extract<
  LocalNodeRequestPayload,
  { method: `hold.${string}` }
>;
export type HoldResult = Extract<
  LocalNodeSuccessResult,
  { method: `hold.${string}` }
>;

export const isHoldRequest = (
  request: LocalNodeRequestPayload,
): request is HoldRequest => request.method.startsWith("hold.");

export const parseHoldRequest = (raw: unknown): HoldRequest => {
  const value = localNodeRequestPayloadSchema.parse(raw);
  if (!isHoldRequest(value)) throw new TypeError("Expected a hold request.");
  return value;
};

export const parseHoldResult = (raw: unknown): HoldResult => {
  const value = localNodeSuccessResultSchema.parse(raw);
  if (
    value.method === "hold.list" ||
    value.method === "hold.place.preview" ||
    value.method === "hold.place.confirm" ||
    value.method === "hold.release.preview" ||
    value.method === "hold.release.confirm"
  )
    return value;
  throw new TypeError("Expected a hold result.");
};

export type HoldDatabaseOperations = {
  readonly executeHoldRequest: (
    actorId: string,
    request: HoldRequest,
  ) => Effect.Effect<HoldResult, NodeRuntimeError>;
};
