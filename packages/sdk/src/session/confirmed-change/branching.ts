import type {
  SessionForkConfirmParameters,
  SessionForkConfirmResult,
  SessionForkPreviewParameters,
  SessionForkPreviewResult,
  SessionSwitchConfirmParameters,
  SessionSwitchConfirmResult,
  SessionSwitchPreviewParameters,
  SessionSwitchPreviewResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../../request/index.js";

/**
 * A Session's fork and switch, each a preview a person confirms. A preview
 * answers for the command, Session, turn and mode it named; a confirmation's
 * receipt names its command, and the Session it created or switched in place.
 */
export type SessionBranchingClient = {
  /** Creates the fork the preview described, under a `session.create` receipt. */
  readonly confirmSessionFork: (
    parameters: SessionForkConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionForkConfirmResult>;
  /** Switches in place, or creates the successor Session, as the preview described. */
  readonly confirmSessionSwitch: (
    parameters: SessionSwitchConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionSwitchConfirmResult>;
  /** What forking the Session at a completed turn, or its newest, would do. Nothing changes yet. */
  readonly previewSessionFork: (
    parameters: SessionForkPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionForkPreviewResult>;
  /** What moving the Session to another executor, connection or model would do. Nothing changes yet. */
  readonly previewSessionSwitch: (
    parameters: SessionSwitchPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionSwitchPreviewResult>;
};
