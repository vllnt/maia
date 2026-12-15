import {
  type CommandReceipt,
  type LocalNodeRequestPayload,
  SESSION_BACKGROUND_TARGET_TYPE,
  sessionBackgroundCancelConfirmResultSchema,
  sessionBackgroundCancelPreviewResultSchema,
  sessionBackgroundListResultSchema,
  sessionForkConfirmResultSchema,
  sessionForkPreviewResultSchema,
  sessionGitShipConfirmResultSchema,
  sessionGitShipPreviewResultSchema,
  sessionGitStatusResultSchema,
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
  sessionSwitchConfirmResultSchema,
  sessionSwitchPreviewResultSchema,
  sessionUnarchiveResultSchema,
  type TurnSteerConfirmParameters,
  type TurnSteerConfirmResult,
  turnSteerConfirmResultSchema,
  turnSteerPreviewResultSchema,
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

import type { SessionBackgroundClient } from "./background.js";
import type { SessionBranchingClient } from "./branching.js";
import type { SessionGitClient } from "./git.js";
import type { SessionMailboxClient } from "./mailbox.js";
import type { SessionMarksClient } from "./marks.js";
import type { SessionNavigationClient } from "./navigation.js";
import type { TurnSteerClient } from "./steer.js";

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

/** An answer for the Session the request named. */
const forSession = (
  parameters: { readonly sessionId: string },
  result: { readonly sessionId: string },
): boolean => result.sessionId === parameters.sessionId;

/** A receipt of this command and method that targets the Session's background jobs. */
const stopNames = (
  receipt: CommandReceipt,
  { commandId, sessionId }: Named,
): boolean =>
  receipt.commandId === commandId &&
  receipt.method === "session.background.cancel.confirm" &&
  receipt.target.type === SESSION_BACKGROUND_TARGET_TYPE &&
  receipt.target.id === sessionId;

type SessionGitOperations<TError> = EffectClient<
  SessionGitClient,
  MaiaClientError | TError
>;

/** A ship: its preview bound to its command and Session, its confirmation a verified mutation. */
const makeSessionShipOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Omit<SessionGitOperations<TError>, "showSessionGitStatus"> => ({
  confirmSessionGitShip: (parameters, options) =>
    verifiedWith(request, options)(
      { method: "session.git.ship.confirm", parameters },
      sessionGitShipConfirmResultSchema,
      (result) =>
        previews(parameters, result) &&
        receiptNames(result.receipt, {
          commandId: parameters.commandId,
          method: "session.git.ship.confirm",
          sessionId: parameters.sessionId,
        }),
    ),
  previewSessionGitShip: (parameters, options) =>
    request(
      { method: "session.git.ship.preview", parameters },
      matching(
        "session.git.ship.preview",
        sessionGitShipPreviewResultSchema,
        (result) => previews(parameters, result),
      ),
      options,
    ),
});

/** Status and ship: each read bound to its Session, the ship a verified mutation. */
export const makeSessionGitOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): SessionGitOperations<TError> => ({
  ...makeSessionShipOperations(request),
  showSessionGitStatus: (parameters, options) =>
    request(
      { method: "session.git.status", parameters },
      matching("session.git.status", sessionGitStatusResultSchema, (result) =>
        forSession(parameters, result),
      ),
      options,
    ),
});

type SessionBackgroundOperations<TError> = EffectClient<
  SessionBackgroundClient,
  MaiaClientError | TError
>;

/** A job's stop: its preview bound to its command, Session and job, its confirmation a verified mutation. */
const makeSessionBackgroundStopOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Omit<SessionBackgroundOperations<TError>, "listSessionBackgroundJobs"> => ({
  confirmSessionBackgroundCancel: (parameters, options) =>
    verifiedWith(request, options)(
      { method: "session.background.cancel.confirm", parameters },
      sessionBackgroundCancelConfirmResultSchema,
      (result) =>
        previews(parameters, result) &&
        result.jobId === parameters.jobId &&
        stopNames(result.receipt, parameters),
    ),
  previewSessionBackgroundCancel: (parameters, options) =>
    request(
      { method: "session.background.cancel.preview", parameters },
      matching(
        "session.background.cancel.preview",
        sessionBackgroundCancelPreviewResultSchema,
        (result) =>
          previews(parameters, result) && result.jobId === parameters.jobId,
      ),
      options,
    ),
});

/** Background jobs: the list bound to its Session, the stop a preview a person confirms. */
export const makeSessionBackgroundOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): SessionBackgroundOperations<TError> => ({
  ...makeSessionBackgroundStopOperations(request),
  listSessionBackgroundJobs: (parameters, options) =>
    request(
      { method: "session.background.list", parameters },
      matching(
        "session.background.list",
        sessionBackgroundListResultSchema,
        (result) => forSession(parameters, result),
      ),
      options,
    ),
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

/**
 * A steer's receipt echoes its command and comes from the running turn it
 * named. A native steer's own receipt targets that turn, which took the
 * input; an interrupt-restart's is the send of the new turn, which it
 * targets, and the named turn is the one interrupted.
 */
const steers = (
  { commandId, turnId }: TurnSteerConfirmParameters,
  { path, receipt, source, turn }: TurnSteerConfirmResult,
): boolean => {
  if (
    receipt.commandId !== commandId ||
    receipt.target.type !== "turn" ||
    source.id !== turnId
  )
    return false;
  return path === "native"
    ? receipt.method === "turn.steer.confirm" &&
        receipt.target.id === turnId &&
        turn.id === turnId
    : receipt.method === "turn.send" &&
        receipt.target.id === turn.id &&
        turn.id !== turnId;
};

/** A steer: its preview bound to its command, turn, revision and input, its confirmation a verified mutation. */
export const makeTurnSteerOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<TurnSteerClient, MaiaClientError | TError> => ({
  confirmTurnSteer: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "turn.steer.confirm", parameters },
        matching("turn.steer.confirm", turnSteerConfirmResultSchema, (result) =>
          steers(parameters, result),
        ),
        options,
      ),
      options,
    ),
  previewTurnSteer: (parameters, options) =>
    request(
      { method: "turn.steer.preview", parameters },
      matching(
        "turn.steer.preview",
        turnSteerPreviewResultSchema,
        (result) =>
          result.commandId === parameters.commandId &&
          result.turnId === parameters.turnId &&
          result.expectedRevision === parameters.expectedRevision &&
          result.input.text === parameters.input.text,
      ),
      options,
    ),
});
