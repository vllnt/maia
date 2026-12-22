import {
  type LocalNodeRequestPayload,
  localNodeRequestPayloadSchema,
  type LocalNodeSuccessResult,
  localNodeSuccessResultSchema,
} from "@maiaos/protocol";
import type { Effect } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

export type WebhooksRequest = Extract<
  LocalNodeRequestPayload,
  { method: `webhooks.${string}` }
>;
export type WebhooksResult = Extract<
  LocalNodeSuccessResult,
  { method: `webhooks.${string}` }
>;

export const isWebhooksRequest = (
  request: LocalNodeRequestPayload,
): request is WebhooksRequest => request.method.startsWith("webhooks.");

export const parseWebhooksRequest = (raw: unknown): WebhooksRequest => {
  const value = localNodeRequestPayloadSchema.parse(raw);
  if (!isWebhooksRequest(value))
    throw new TypeError("Expected a webhooks request.");
  return value;
};

export const parseWebhooksResult = (raw: unknown): WebhooksResult => {
  const value = localNodeSuccessResultSchema.parse(raw);
  if (value.method.startsWith("webhooks.")) return value as WebhooksResult;
  throw new TypeError("Expected a webhooks result.");
};

/** A change of host memory level; the registry's payload schema checks the values. */
export type MemoryChange = {
  readonly availablePercent: number;
  readonly level: string;
  readonly previousLevel: string;
  readonly thresholdPercent: number;
};

export type WebhooksDatabaseOperations = {
  readonly executeWebhooksRequest: (
    actorId: string,
    request: WebhooksRequest,
  ) => Effect.Effect<WebhooksResult, NodeRuntimeError>;
  /** Journals `admission.refused` in its own transaction, after the refused command rolled back. */
  readonly recordAdmissionRefused: (input: {
    readonly reasonClass: string;
    readonly scope: string;
    readonly sessionId?: string;
  }) => Effect.Effect<void, NodeRuntimeError>;
  /** Journals `node.memory.changed`; the caller reports each level change once. */
  readonly recordMemoryChanged: (
    input: MemoryChange,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Journals `node.started` with how the previous run ended. */
  readonly recordNodeStarted: Effect.Effect<void, NodeRuntimeError>;
  readonly recordNodeStopping: (
    reason: "stop",
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Journals `update.done` once for the update; false when the journal already holds it. */
  readonly recordUpdateDone: (input: {
    readonly to: string;
    readonly updateId: string;
  }) => Effect.Effect<boolean, NodeRuntimeError>;
};
