import type {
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
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

/**
 * The marks a person puts on one Session: its title, its pin, its model and
 * effort, its archive state, and their own read mark and snooze. Each is a
 * command whose receipt echoes the command ID and targets the named Session.
 */
export type SessionMarksClient = {
  /** Ends the acting person's snooze of the Session. */
  readonly clearSessionSnooze: (
    parameters: SessionSnoozeClearParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionSnoozeClearResult>;
  /** Marks the Session read for the acting person. */
  readonly markSessionRead: (
    parameters: SessionReadMarkParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionReadMarkResult>;
  /** Pins or unpins the Session at its current revision. */
  readonly pinSession: (
    parameters: SessionPinParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionPinResult>;
  /** Renames the Session at its current revision. */
  readonly renameSession: (
    parameters: SessionRenameParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionRenameResult>;
  /** Sets the model, the effort or both that the Session's next turn takes. */
  readonly setSessionSettings: (
    parameters: SessionSettingsSetParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionSettingsSetResult>;
  /** Snoozes the Session for the acting person until a time. */
  readonly setSessionSnooze: (
    parameters: SessionSnoozeSetParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionSnoozeSetResult>;
  /** Restores an archived Session at its current revision. */
  readonly unarchiveSession: (
    parameters: SessionUnarchiveParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionUnarchiveResult>;
};
