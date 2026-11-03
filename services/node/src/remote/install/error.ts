import { Data } from "effect";

import type { Blocker, HostFacts } from "../host/index.js";

export type RemoteInstallErrorCode =
  | "artifacts_invalid"
  | "blocked"
  | "busy"
  | "not_installed"
  | "not_ready"
  | "paused"
  | "plan_changed"
  | "probe_failed"
  | "reboot_unsafe"
  | "rolled_back"
  | "step_failed";

/** Every remote install, rollback and uninstall failure, with its evidence. */
export class RemoteInstallError extends Data.TaggedError("RemoteInstallError")<{
  readonly blockers?: readonly Blocker[];
  readonly code: RemoteInstallErrorCode;
  readonly detail?: string;
  readonly facts?: HostFacts;
  readonly message: string;
  /** The command that recovers, when the step changed the host before it failed. */
  readonly remedy?: string;
}> {}
