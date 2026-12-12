import type {
  LocalNodeRequestOptions,
  SessionPinParameters,
  SessionReadMarkParameters,
  SessionRenameParameters,
  SessionSettingsSetParameters,
  SessionSnoozeClearParameters,
  SessionSnoozeSetParameters,
  SessionUnarchiveParameters,
} from "@maiaos/sdk";
import type { LocalNodeEffectClient } from "@maiaos/sdk/node/effect";
import type * as Effect from "effect/Effect";

import type {
  CliNodeEffect,
  CliNodeOperations,
} from "../../local-node/index.js";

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

/** The marks on the Session itself: title, pin, model and effort, archive. */
const makeSessionRecordMarks = (node: CliNodeOperations) => ({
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

/** The acting person's own read mark and snooze of the Session. */
const makeSessionTriageMarks = (node: CliNodeOperations) => ({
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
export const makeSessionMarksClient = (node: CliNodeOperations) => ({
  ...makeSessionRecordMarks(node),
  ...makeSessionTriageMarks(node),
});

/** The Session mark operations a command takes from the CLI's context. */
export type SessionMarks = ReturnType<typeof makeSessionMarksClient>;
