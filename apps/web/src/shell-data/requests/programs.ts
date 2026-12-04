import { Effect } from "effect";

import { FAULT_MESSAGES, readNode, writeNode } from "../../connection";
import type {
  PendingRequest,
  RequestReply,
} from "../../preview-shell/conversation/answer";

import { decisionOf, heldOf, type ReadRequest } from "./map";

/** Reads one approval (`approval.show`); a fault becomes its words, so one unreadable request never hides the others. */
export const readRequest = (approvalId: string) =>
  readNode((client, options) =>
    client.showApproval({ approvalId }, options),
  ).pipe(
    Effect.map(({ approval }): ReadRequest => heldOf(approval)),
    Effect.catch((error) =>
      Effect.succeed<ReadRequest>({
        status: "unreadable",
        text: FAULT_MESSAGES[error],
      }),
    ),
  );

/** Reads the requests at once, side by side, keyed by approval id. */
export const readRequests = (ids: readonly string[]) =>
  Effect.forEach(
    ids,
    (id) => Effect.map(readRequest(id), (read) => [id, read] as const),
    { concurrency: "unbounded" },
  ).pipe(Effect.map((entries) => new Map(entries)));

/** Sends the person's reply to the request they read (`approval.respond`), bound to its digest. */
export const respondTo = (
  approvalId: string,
  read: { readonly digest: string; readonly request?: PendingRequest },
  reply: RequestReply,
) =>
  writeNode((client, { commandId, options }) =>
    client.respondToApproval(
      {
        approvalId,
        commandId,
        requestDigest: read.digest,
        ...decisionOf(reply, read.request),
      },
      options,
    ),
  );
