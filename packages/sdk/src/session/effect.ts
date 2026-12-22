import {
  type CommandReceipt,
  type LocalNodeRequestPayload,
  sessionInboxAckResultSchema,
  sessionInboxCheckResultSchema,
  sessionMessageSendResultSchema,
  sessionPinResultSchema,
  sessionPlacementShowResultSchema,
  sessionReadMarkResultSchema,
  sessionRenameResultSchema,
  sessionSearchResultSchema,
  sessionSettingsSetResultSchema,
  sessionSnoozeClearResultSchema,
  sessionSnoozeSetResultSchema,
  sessionUnarchiveResultSchema,
} from "@maiaos/protocol";

import type {
  EffectClient,
  LocalNodeEffectRequester,
} from "../request/effect.js";
import type {
  LocalNodeRequestOptions,
  MaiaClientError,
} from "../request/index.js";

import {
  matching,
  type Named,
  type Parser,
  verifiedWith,
} from "./confirmed-change/effect.js";
import type { SessionMailboxClient } from "./mailbox.js";
import type { SessionMarksClient } from "./marks.js";
import type { SessionNavigationClient } from "./navigation.js";

export {
  makeSessionBackgroundOperations,
  makeSessionBranchingOperations,
  makeSessionGitOperations,
  makeTurnSteerOperations,
} from "./confirmed-change/effect.js";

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

/**
 * One Session mark: its receipt echoes the command ID sent and targets the
 * Session the request named. The schema already ties the receipt to the
 * Session the result carries.
 */
const markWith =
  <TError>(
    request: LocalNodeEffectRequester<TError>,
    options: LocalNodeRequestOptions,
  ) =>
  <TResult extends { readonly receipt: CommandReceipt }>(
    payload: LocalNodeRequestPayload & { readonly parameters: Named },
    schema: Parser<TResult>,
  ) =>
    verifiedWith(request, options)(
      payload,
      schema,
      ({ receipt }) =>
        receipt.commandId === payload.parameters.commandId &&
        receipt.target.id === payload.parameters.sessionId,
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

/** Placement and search: each answer bound to the executor or the Project its request named. */
export const makeSessionNavigationOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<SessionNavigationClient, MaiaClientError | TError> => ({
  searchSessions: (parameters, options) =>
    request(
      { method: "session.search", parameters },
      matching(
        "session.search",
        sessionSearchResultSchema,
        ({ items }) =>
          items.length <= (parameters.limit ?? items.length) &&
          items.every(
            (hit) =>
              parameters.projectId === undefined ||
              hit.projectId === parameters.projectId,
          ),
      ),
      options,
    ),
  showSessionPlacement: (parameters, options) =>
    request(
      { method: "session.placement.show", parameters },
      matching(
        "session.placement.show",
        sessionPlacementShowResultSchema,
        (result) => result.executor.id === parameters.executor,
      ),
      options,
    ),
});
