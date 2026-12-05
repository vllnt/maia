import type {
  InboxListResult,
  InboxRespondResult,
  InboxSettleResult,
  InboxShowResult,
  InboxSnoozeResult,
  InvocationContextShowResult,
  LocalNodeRequestPayload,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type { InboxProposalRunner, InboxService } from "./service.js";

export type InboxRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `inbox.${string}` }
>;

export const isInboxRequest = (
  request: LocalNodeRequestPayload,
): request is InboxRequest => request.method.startsWith("inbox.");

const sessionOnly = () =>
  makeNodeRuntimeError(
    "role_denied",
    "A Session posts a must-read text with its own credential; a person reads it.",
  );

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "The inbox requires an authenticated person without an Invocation attachment.",
  );

type InboxResult =
  | InboxListResult
  | InboxRespondResult
  | InboxSettleResult
  | InboxShowResult
  | InboxSnoozeResult;

/**
 * What the handler runs on: the inbox service, the read of the authenticated
 * client's invocation context that the Node composes from its profile, and
 * the Node's operator path that runs a proposal its person confirms.
 */
export type InboxRequestServices = {
  readonly client: Effect.Effect<InvocationContextShowResult, NodeRuntimeError>;
  readonly inbox: InboxService;
  readonly run?: InboxProposalRunner;
};

/**
 * Precondition: the Node transport authenticated a client and refused
 * coordinators and Session credentials. The inbox answers for the principal
 * that authenticated, never for one the request names: an attached principal
 * is never upgraded.
 */
export const executeInboxRequest = Effect.fn("Inbox.executeRequest")(function* (
  services: InboxRequestServices,
  request: InboxRequest,
  invocationCredential?: Uint8Array,
): Effect.fn.Return<InboxResult, NodeRuntimeError> {
  if (invocationCredential !== undefined)
    return yield* Effect.fail(operatorRequired());
  const client = yield* services.client;
  if (client.attachmentUsed || client.principal.kind !== "client")
    return yield* Effect.fail(operatorRequired());
  const { inbox, run } = services;
  const actorId = client.actorId;
  switch (request.method) {
    case "inbox.list":
      return yield* inbox.list(actorId, request.parameters);
    case "inbox.post":
      return yield* Effect.fail(sessionOnly());
    case "inbox.respond":
      return yield* inbox.respond(actorId, request.parameters, run);
    case "inbox.settle":
      return yield* inbox.settle(actorId, request.parameters);
    case "inbox.show":
      return yield* inbox.show(actorId, request.parameters.itemId);
    case "inbox.snooze":
      return yield* inbox.snooze(actorId, request.parameters);
    default:
      return request satisfies never;
  }
});
