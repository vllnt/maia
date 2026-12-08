import { Effect } from "effect";

import {
  type Connection,
  FAULT_MESSAGES,
  readNode,
  writeNode,
} from "../../connection";
import type { ConfirmationRead } from "../../preview-shell/frame";

import { confirmationOf } from "./map";

/**
 * The bot's proposal a confirmation item holds (`inbox.show`). It never
 * fails: a read the Node refused is a text that says why.
 */
export const readConfirmation = (
  itemId: string,
): Effect.Effect<ConfirmationRead, never, Connection> =>
  readNode((client, options) => client.showInboxItem({ itemId }, options)).pipe(
    Effect.map((shown) => confirmationOf(shown)),
    Effect.catch((error) =>
      Effect.succeed<ConfirmationRead>({
        status: "failed",
        text: FAULT_MESSAGES[error],
      }),
    ),
  );

/** Approves or denies a bot's proposal (`inbox.respond`), bound to the digest the person read. */
export const respondToConfirmation = ({
  approve,
  digest,
  itemId,
}: {
  readonly approve: boolean;
  readonly digest: string;
  readonly itemId: string;
}) =>
  writeNode((client, { commandId, options }) =>
    client.respondToInboxItem(
      {
        commandId,
        decision: approve ? "approve" : "deny",
        itemId,
        requestDigest: digest,
      },
      options,
    ),
  );
