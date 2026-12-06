import {
  type InboxListParameters,
  inboxListResultSchema,
  type InboxPostParameters,
  inboxPostResultSchema,
  type InboxRespondParameters,
  type InboxRespondResult,
  inboxRespondResultSchema,
  type InboxSettleParameters,
  inboxSettleResultSchema,
  type InboxShowParameters,
  inboxShowResultSchema,
  type InboxSnoozeParameters,
  inboxSnoozeResultSchema,
} from "@maiaos/protocol";

import { decided } from "../approval/effect.js";
import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { InboxClient } from "./inbox.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The inbox response did not match the request.",
    );
};

const parseList = (value: unknown, input: InboxListParameters) => {
  const result = inboxListResultSchema.parse(value);
  const state = input.state ?? "open";
  requireMatch(
    result.items.length <= input.limit &&
      result.items.every((item) => item.state === state),
  );
  return result;
};
const parseShow = (value: unknown, input: InboxShowParameters) => {
  const result = inboxShowResultSchema.parse(value);
  requireMatch(result.item.itemId === input.itemId);
  return result;
};
/** An answer to an approval, or a person's decision on a bot's proposal (B4), as the request asked. */
const respondMatches = (
  result: InboxRespondResult,
  input: InboxRespondParameters,
): boolean => {
  if ("approval" in result) {
    const { approval } = result;
    return (
      approval.requestDigest === input.requestDigest &&
      decided(approval.status, input, approval.resolution?.forSession === true)
    );
  }
  const { confirmation } = result;
  return (
    confirmation.requestDigest === input.requestDigest &&
    confirmation.status ===
      (input.decision === "approve" ? "confirmed" : "denied")
  );
};
const parseRespond = (value: unknown, input: InboxRespondParameters) => {
  const result = inboxRespondResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.item.itemId === input.itemId &&
      respondMatches(result, input),
  );
  return result;
};
const parseSettle = (value: unknown, input: InboxSettleParameters) => {
  const result = inboxSettleResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.item.itemId === input.itemId &&
      result.item.state === "settled",
  );
  return result;
};
const parseSnooze = (value: unknown, input: InboxSnoozeParameters) => {
  const result = inboxSnoozeResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.item.itemId === input.itemId &&
      result.item.state === "snoozed" &&
      result.item.snoozedUntil === input.until,
  );
  return result;
};

/** The must-read item this post made, or the one a retry with its command ID made. */
const parsePost = (value: unknown, input: InboxPostParameters) => {
  const result = inboxPostResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId && result.item.title === input.title,
  );
  return result;
};

/** What a person reads of their inbox on one Node. */
const makeInboxReads = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<
  Pick<InboxClient, "listInbox" | "showInboxItem">,
  MaiaClientError | TError
> => ({
  listInbox: (parameters, options) =>
    request(
      { method: "inbox.list", parameters },
      { parse: (value) => parseList(value, parameters) },
      options,
    ),
  showInboxItem: (parameters, options) =>
    request(
      { method: "inbox.show", parameters },
      { parse: (value) => parseShow(value, parameters) },
      options,
    ),
});

/** The answer to the request an item holds, with a receipt. */
const makeInboxAnswer = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<
  Pick<InboxClient, "respondToInboxItem">,
  MaiaClientError | TError
> => ({
  respondToInboxItem: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "inbox.respond", parameters },
        { parse: (value) => parseRespond(value, parameters) },
        options,
      ),
      options,
    ),
});

/** What a person changes in an item without answering it: a settle or a snooze, each with a receipt. */
const makeInboxChanges = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<
  Pick<InboxClient, "settleInboxItem" | "snoozeInboxItem">,
  MaiaClientError | TError
> => ({
  settleInboxItem: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "inbox.settle", parameters },
        { parse: (value) => parseSettle(value, parameters) },
        options,
      ),
      options,
    ),
  snoozeInboxItem: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "inbox.snooze", parameters },
        { parse: (value) => parseSnooze(value, parameters) },
        options,
      ),
      options,
    ),
});

/** A Session's text for its person to read (MUSTREAD-1), with a receipt. */
const makeInboxPost = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<
  Pick<InboxClient, "postInboxItem">,
  MaiaClientError | TError
> => ({
  postInboxItem: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "inbox.post", parameters },
        { parse: (value) => parsePost(value, parameters) },
        options,
      ),
      options,
    ),
});

/** A person's inbox on one Node: what waits for them, answered, settled or snoozed with a receipt. */
export const makeInboxOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<InboxClient, MaiaClientError | TError> => ({
  ...makeInboxReads(request),
  ...makeInboxPost(request),
  ...makeInboxAnswer(request),
  ...makeInboxChanges(request),
});
