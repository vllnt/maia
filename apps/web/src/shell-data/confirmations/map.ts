import type { InboxShowResult } from "@maiaos/sdk";

import type {
  BotConfirmation,
  ConfirmationRead,
} from "../../preview-shell/frame";

/** What the page says of an item whose proposal the Node did not return. */
export const NO_PROPOSAL = "This item holds no proposal to confirm.";

/** An operation's input as the person reads it: pretty JSON, two spaces deep. */
export const prettyInputOf = (input: Readonly<Record<string, unknown>>) =>
  JSON.stringify(input, undefined, 2);

/**
 * A confirmation item as the card shows it (`inbox.show`): the bot that
 * asks by the display name the Node joins, or its id without one, the
 * operation, its input as pretty JSON and the digest a reply repeats. An
 * item without a proposal says so.
 */
export const confirmationOf = ({
  confirmation,
}: Pick<InboxShowResult, "confirmation">): ConfirmationRead => {
  if (confirmation === undefined)
    return { status: "failed", text: NO_PROPOSAL };
  const {
    input,
    operation,
    principalId,
    principalName,
    requestDigest,
    status,
  } = confirmation;
  const shown: BotConfirmation = {
    botId: principalId,
    ...(principalName === undefined ? {} : { botName: principalName }),
    digest: requestDigest,
    input: prettyInputOf(input),
    operation,
    status,
  };
  return { confirmation: shown, status: "ready" };
};
