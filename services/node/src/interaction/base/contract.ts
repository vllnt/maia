import type { DatabaseSync } from "node:sqlite";

import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";

export type InteractionRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `interaction.${string}` }
>;
export type InteractionMutationRequest = Exclude<
  InteractionRequest,
  { readonly method: "interaction.list" | "interaction.show" }
>;
export type InteractionResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: `interaction.${string}` }
>;
export type InteractionStoreContext = {
  readonly actorId: string;
  /** Signs list cursors; the coordination store keeps it (see cursor.ts). */
  readonly cursorSecret: string;
  readonly database: DatabaseSync;
  readonly newInteractionId: () => string;
  readonly now: string;
};
export type InteractionScope = {
  readonly projectId: string;
  readonly sessionId: string;
};

export const isInteractionRequest = (
  request: LocalNodeRequestPayload,
): request is InteractionRequest => request.method.startsWith("interaction.");

export const INTERACTION_AGGREGATE_TYPE = "interaction";
export const nullValue: null = JSON.parse("null");
