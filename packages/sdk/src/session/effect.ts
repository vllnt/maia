import {
  type CommandReceipt,
  type LocalNodeRequestPayload,
  sessionInboxAckResultSchema,
  sessionInboxCheckResultSchema,
  sessionMessageSendResultSchema,
  sessionPinResultSchema,
  sessionReadMarkResultSchema,
  sessionRenameResultSchema,
  sessionSettingsSetResultSchema,
  sessionSnoozeClearResultSchema,
  sessionSnoozeSetResultSchema,
  sessionUnarchiveResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import {
  type LocalNodeRequestOptions,
  MaiaClientError,
} from "../request/index.js";

import type { SessionMailboxClient } from "./mailbox.js";
import type { SessionMarksClient } from "./marks.js";

export const makeSessionMailboxOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<SessionMailboxClient, TError> => ({
  acknowledgeSessionDelivery: (parameters, options) =>
    request(
      { method: "session.inbox.ack", parameters },
      sessionInboxAckResultSchema,
      options,
    ),
  checkSessionInbox: (parameters, options) =>
    request(
      { method: "session.inbox.check", parameters },
      sessionInboxCheckResultSchema,
      options,
    ),
  sendSessionMessage: (parameters, options) =>
    request(
      { method: "session.message.send", parameters },
      sessionMessageSendResultSchema,
      options,
    ),
});

type MarkCommand = { readonly commandId: string; readonly sessionId: string };

/**
 * The result schema of a Session mark, checked further: its receipt echoes
 * the command ID sent and targets the Session the request named. The schema
 * already ties the receipt to the Session the result carries.
 */
const markReceipt = <TResult extends { readonly receipt: CommandReceipt }>(
  schema: { readonly parse: (value: unknown) => TResult },
  { commandId, sessionId }: MarkCommand,
) => ({
  parse: (value: unknown): TResult => {
    const result = schema.parse(value);
    if (
      result.receipt.commandId !== commandId ||
      result.receipt.target.id !== sessionId
    )
      throw new MaiaClientError(
        "invalid_response",
        `The ${result.receipt.method} response did not match the request.`,
      );
    return result;
  },
});

/** One mark as a verified mutation: an unconfirmed answer reports `outcome_unknown`. */
const markWith =
  <TError>(
    request: LocalNodeEffectRequester<TError>,
    options: LocalNodeRequestOptions,
  ) =>
  <TResult extends { readonly receipt: CommandReceipt }>(
    payload: LocalNodeRequestPayload & { readonly parameters: MarkCommand },
    schema: { readonly parse: (value: unknown) => TResult },
  ) =>
    verifiedMutation(
      request(payload, markReceipt(schema, payload.parameters), options),
      options,
    );

type SessionMarkOperations<TError> = EffectClient<
  SessionMarksClient,
  MaiaClientError | TError
>;

/** The marks on the Session itself, each at its revision. */
const makeSessionRecordMarks = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Omit<
  SessionMarkOperations<TError>,
  "clearSessionSnooze" | "markSessionRead" | "setSessionSnooze"
> => ({
  pinSession: (parameters, options) =>
    markWith(request, options)(
      { method: "session.pin", parameters },
      sessionPinResultSchema,
    ),
  renameSession: (parameters, options) =>
    markWith(request, options)(
      { method: "session.rename", parameters },
      sessionRenameResultSchema,
    ),
  setSessionSettings: (parameters, options) =>
    markWith(request, options)(
      { method: "session.settings.set", parameters },
      sessionSettingsSetResultSchema,
    ),
  unarchiveSession: (parameters, options) =>
    markWith(request, options)(
      { method: "session.unarchive", parameters },
      sessionUnarchiveResultSchema,
    ),
});

/** The acting person's own read mark and snooze of the Session. */
const makeSessionTriageMarks = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<
  SessionMarkOperations<TError>,
  "clearSessionSnooze" | "markSessionRead" | "setSessionSnooze"
> => ({
  clearSessionSnooze: (parameters, options) =>
    markWith(request, options)(
      { method: "session.snooze.clear", parameters },
      sessionSnoozeClearResultSchema,
    ),
  markSessionRead: (parameters, options) =>
    markWith(request, options)(
      { method: "session.read.mark", parameters },
      sessionReadMarkResultSchema,
    ),
  setSessionSnooze: (parameters, options) =>
    markWith(request, options)(
      { method: "session.snooze.set", parameters },
      sessionSnoozeSetResultSchema,
    ),
});

export const makeSessionMarksOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): SessionMarkOperations<TError> => ({
  ...makeSessionRecordMarks(request),
  ...makeSessionTriageMarks(request),
});
