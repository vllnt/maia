import type {
  LocalNodeRequestOptions,
  SessionPinParameters,
  SessionPinResult,
  SessionReadMarkParameters,
  SessionReadMarkResult,
  SessionRenameParameters,
  SessionRenameResult,
  SessionSettingsSetParameters,
  SessionSettingsSetResult,
  SessionSnoozeClearParameters,
  SessionSnoozeClearResult,
  SessionSnoozeSetParameters,
  SessionSnoozeSetResult,
  SessionUnarchiveParameters,
  SessionUnarchiveResult,
} from "@maiaos/sdk";
import type { LocalNodeEffectClient } from "@maiaos/sdk/node/effect";
import type * as Effect from "effect/Effect";

import type {
  CliNodeEffect,
  CliNodeOperations,
} from "../../../local-node/index.js";

/** The marks on the Session itself: title, pin, model and effort, archive. */
type SessionRecordMarks = {
  readonly pinSession: (
    parameters: SessionPinParameters,
  ) => CliNodeEffect<SessionPinResult>;
  readonly renameSession: (
    parameters: SessionRenameParameters,
  ) => CliNodeEffect<SessionRenameResult>;
  readonly setSessionSettings: (
    parameters: SessionSettingsSetParameters,
  ) => CliNodeEffect<SessionSettingsSetResult>;
  readonly unarchiveSession: (
    parameters: SessionUnarchiveParameters,
  ) => CliNodeEffect<SessionUnarchiveResult>;
};

/** The acting person's own read mark and snooze of the Session. */
type SessionTriageMarks = {
  readonly clearSessionSnooze: (
    parameters: SessionSnoozeClearParameters,
  ) => CliNodeEffect<SessionSnoozeClearResult>;
  readonly markSessionRead: (
    parameters: SessionReadMarkParameters,
  ) => CliNodeEffect<SessionReadMarkResult>;
  readonly setSessionSnooze: (
    parameters: SessionSnoozeSetParameters,
  ) => CliNodeEffect<SessionSnoozeSetResult>;
};

/** The Session mark operations a command takes from the CLI's context. */
export type SessionMarks = SessionRecordMarks & SessionTriageMarks;

/**
 * One Session mark through this command's Node: the SDK checks the request
 * and the receipt, and an unknown outcome names the command ID to reconcile.
 */
const mark =
  <TParameters extends { readonly commandId: string }, TResult>(
    node: CliNodeOperations,
    operation: (
      client: LocalNodeEffectClient,
      parameters: TParameters,
      options: LocalNodeRequestOptions,
    ) => Effect.Effect<TResult, unknown>,
  ) =>
  (parameters: TParameters): CliNodeEffect<TResult> =>
    node.runNodeClientOperation(
      (client, options) => operation(client, parameters, options),
      { commandId: parameters.commandId },
    );

const makeSessionRecordMarks = (
  node: CliNodeOperations,
): SessionRecordMarks => ({
  pinSession: mark(node, (client, parameters: SessionPinParameters, options) =>
    client.pinSession(parameters, options),
  ),
  renameSession: mark(
    node,
    (client, parameters: SessionRenameParameters, options) =>
      client.renameSession(parameters, options),
  ),
  setSessionSettings: mark(
    node,
    (client, parameters: SessionSettingsSetParameters, options) =>
      client.setSessionSettings(parameters, options),
  ),
  unarchiveSession: mark(
    node,
    (client, parameters: SessionUnarchiveParameters, options) =>
      client.unarchiveSession(parameters, options),
  ),
});

const makeSessionTriageMarks = (
  node: CliNodeOperations,
): SessionTriageMarks => ({
  clearSessionSnooze: mark(
    node,
    (client, parameters: SessionSnoozeClearParameters, options) =>
      client.clearSessionSnooze(parameters, options),
  ),
  markSessionRead: mark(
    node,
    (client, parameters: SessionReadMarkParameters, options) =>
      client.markSessionRead(parameters, options),
  ),
  setSessionSnooze: mark(
    node,
    (client, parameters: SessionSnoozeSetParameters, options) =>
      client.setSessionSnooze(parameters, options),
  ),
});

/** The marks a person puts on one Session. */
export const makeSessionMarksClient = (
  node: CliNodeOperations,
): SessionMarks => ({
  ...makeSessionRecordMarks(node),
  ...makeSessionTriageMarks(node),
});
