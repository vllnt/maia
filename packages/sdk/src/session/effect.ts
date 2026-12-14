import {
  type CommandReceipt,
  type LocalNodeRequestPayload,
  sessionForkConfirmResultSchema,
  sessionForkPreviewResultSchema,
  sessionInboxAckResultSchema,
  sessionInboxCheckResultSchema,
  sessionMessageSendResultSchema,
  sessionPinResultSchema,
  sessionReadMarkResultSchema,
  sessionRenameResultSchema,
  sessionSettingsSetResultSchema,
  sessionSnoozeClearResultSchema,
  sessionSnoozeSetResultSchema,
  sessionSwitchConfirmResultSchema,
  sessionSwitchPreviewResultSchema,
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

import type { SessionBranchingClient } from "./branching.js";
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

type Named = { readonly commandId: string; readonly sessionId: string };
type Parser<TResult> = { readonly parse: (value: unknown) => TResult };

/** A result schema that also requires the answer to match the request; otherwise `invalid_response`. */
const matching = <TResult>(
  method: string,
  schema: Parser<TResult>,
  matches: (result: TResult) => boolean,
): Parser<TResult> => ({
  parse: (value) => {
    const result = schema.parse(value);
    if (!matches(result))
      throw new MaiaClientError(
        "invalid_response",
        `The ${method} response did not match the request.`,
      );
    return result;
  },
});

/** A command as a verified mutation: an answer that does not match its request reports `outcome_unknown`. */
const verifiedWith =
  <TError>(
    request: LocalNodeEffectRequester<TError>,
    options: LocalNodeRequestOptions,
  ) =>
  <TResult>(
    payload: LocalNodeRequestPayload & { readonly parameters: Named },
    schema: Parser<TResult>,
    matches: (result: TResult) => boolean,
  ) =>
    verifiedMutation(
      request(payload, matching(payload.method, schema, matches), options),
      options,
    );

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

/** A receipt of this command and method that targets this Session. */
const receiptNames = (
  receipt: CommandReceipt,
  expected: {
    readonly commandId: string;
    readonly method: string;
    readonly sessionId: string;
  },
): boolean =>
  receipt.commandId === expected.commandId &&
  receipt.method === expected.method &&
  receipt.target.type === "session" &&
  receipt.target.id === expected.sessionId;

type SuccessorResult = {
  readonly mode?: string;
  readonly receipt: CommandReceipt;
  readonly session: { readonly id: string };
  readonly sourceSessionId: string;
};

/**
 * A confirmation's result for the Session it named: a successor (a fork, or
 * a switch to a new Session) is another Session, under the `session.create`
 * receipt of the Session it returns; an in-place switch under its own
 * receipt, keeping the Session it named.
 */
const confirmsFor =
  ({ commandId, sessionId }: Named, inPlace: boolean) =>
  (result: SuccessorResult): boolean => {
    if (result.sourceSessionId !== sessionId) return false;
    if (!inPlace)
      return (
        result.mode !== "in-place" &&
        result.session.id !== sessionId &&
        receiptNames(result.receipt, {
          commandId,
          method: "session.create",
          sessionId: result.session.id,
        })
      );
    return (
      result.mode === "in-place" &&
      result.session.id === sessionId &&
      receiptNames(result.receipt, {
        commandId,
        method: "session.switch.confirm",
        sessionId,
      })
    );
  };

/** A preview of the command and Session the request named. */
const previews = (parameters: Named, result: Named): boolean =>
  result.commandId === parameters.commandId &&
  result.sessionId === parameters.sessionId;

type Rerun = undefined | { readonly text?: string };

/** The same rerun, or none: a preview never adds, drops or edits one. */
const sameRerun = (asked: Rerun, answered: Rerun): boolean =>
  (asked === undefined) === (answered === undefined) &&
  asked?.text === answered?.text;

type SwitchTarget = {
  readonly connectionId?: string;
  readonly executor?: string;
  readonly model?: string;
};

/** The same switch target, field by field: a preview never adds, drops or replaces one. */
const sameTarget = (asked: SwitchTarget, answered: SwitchTarget): boolean =>
  asked.connectionId === answered.connectionId &&
  asked.executor === answered.executor &&
  asked.model === answered.model;

type SessionBranchingOperations<TError> = EffectClient<
  SessionBranchingClient,
  MaiaClientError | TError
>;

const makeSessionForkOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<
  SessionBranchingOperations<TError>,
  "confirmSessionFork" | "previewSessionFork"
> => ({
  confirmSessionFork: (parameters, options) =>
    verifiedWith(request, options)(
      { method: "session.fork.confirm", parameters },
      sessionForkConfirmResultSchema,
      confirmsFor(parameters, false),
    ),
  previewSessionFork: (parameters, options) =>
    request(
      { method: "session.fork.preview", parameters },
      matching(
        "session.fork.preview",
        sessionForkPreviewResultSchema,
        (result) =>
          previews(parameters, result) &&
          (parameters.turnId === undefined ||
            result.turnId === parameters.turnId) &&
          sameRerun(parameters.rerun, result.rerun),
      ),
      options,
    ),
});

const makeSessionSwitchOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<
  SessionBranchingOperations<TError>,
  "confirmSessionSwitch" | "previewSessionSwitch"
> => ({
  confirmSessionSwitch: (parameters, options) =>
    verifiedWith(request, options)(
      { method: "session.switch.confirm", parameters },
      sessionSwitchConfirmResultSchema,
      confirmsFor(parameters, parameters.mode === "in-place"),
    ),
  previewSessionSwitch: (parameters, options) =>
    request(
      { method: "session.switch.preview", parameters },
      matching(
        "session.switch.preview",
        sessionSwitchPreviewResultSchema,
        (result) =>
          previews(parameters, result) &&
          result.mode === parameters.mode &&
          sameTarget(parameters.target, result.target),
      ),
      options,
    ),
});

/** Fork and switch: each preview bound to its request, each confirmation a verified mutation. */
export const makeSessionBranchingOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): SessionBranchingOperations<TError> => ({
  ...makeSessionForkOperations(request),
  ...makeSessionSwitchOperations(request),
});
