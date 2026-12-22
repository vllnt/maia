import type {
  SessionBackgroundCancelConfirmParameters,
  SessionBackgroundCancelConfirmResult,
  SessionBackgroundCancelPreviewParameters,
  SessionBackgroundCancelPreviewResult,
  SessionBackgroundListParameters,
  SessionBackgroundListResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../../request/index.js";

/**
 * The background jobs a Session's harness runs: their list, and stopping
 * one as a preview a person confirms. A read and a preview answer for the
 * Session and job they named; a stop's receipt names its command and the
 * Session's background jobs.
 */
export type SessionBackgroundClient = {
  /** Stops the one job the preview sealed. */
  readonly confirmSessionBackgroundCancel: (
    parameters: SessionBackgroundCancelConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionBackgroundCancelConfirmResult>;
  /** The Session's background jobs as its live harness reports them now. */
  readonly listSessionBackgroundJobs: (
    parameters: SessionBackgroundListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionBackgroundListResult>;
  /** What stopping one running job would do. Nothing changes yet. */
  readonly previewSessionBackgroundCancel: (
    parameters: SessionBackgroundCancelPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionBackgroundCancelPreviewResult>;
};
