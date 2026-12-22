import type {
  SessionGitShipConfirmParameters,
  SessionGitShipConfirmResult,
  SessionGitShipPreviewParameters,
  SessionGitShipPreviewResult,
  SessionGitStatusParameters,
  SessionGitStatusResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../../request/index.js";

/**
 * A coding Session's worktree in Git: its status, and shipping it to the
 * code host as a preview a person confirms. A read and a preview answer for
 * the Session they named; a ship's receipt names its command and that
 * Session.
 */
export type SessionGitClient = {
  /** Commits, pushes and opens or updates the pull request the preview sealed. */
  readonly confirmSessionGitShip: (
    parameters: SessionGitShipConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionGitShipConfirmResult>;
  /** What shipping the Session's worktree would commit, push and open. Nothing changes yet. */
  readonly previewSessionGitShip: (
    parameters: SessionGitShipPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionGitShipPreviewResult>;
  /** The Session worktree's branch, head and changes against its base and upstream. */
  readonly showSessionGitStatus: (
    parameters: SessionGitStatusParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionGitStatusResult>;
};
