import { Data } from "effect";

import type { Blocker, HostFacts } from "../../host/index.js";

/** Every code a remote install failure carries; an updater reads them back from the installer of another release. */
export const REMOTE_INSTALL_ERROR_CODES = [
  "artifacts_invalid",
  "blocked",
  "busy",
  "not_installed",
  "not_ready",
  "paused",
  "plan_changed",
  "probe_failed",
  "reboot_unsafe",
  "rolled_back",
  "step_failed",
] as const;

export type RemoteInstallErrorCode =
  (typeof REMOTE_INSTALL_ERROR_CODES)[number];

/** Every remote install, rollback and uninstall failure, with its evidence. */
export class RemoteInstallError extends Data.TaggedError("RemoteInstallError")<{
  readonly blockers?: readonly Blocker[];
  readonly code: RemoteInstallErrorCode;
  readonly detail?: string;
  readonly facts?: HostFacts;
  /**
   * Set when a check before any change found that the Node cannot take the
   * release: the updater holds that release with this message as its reason
   * and the Node keeps running unchanged. No install sets it now; an older
   * macOS updater set it for a release that would migrate the data.
   */
  readonly held?: true;
  readonly message: string;
  /** The command that recovers, when the step changed the host before it failed. */
  readonly remedy?: string;
}> {}
