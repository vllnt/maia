import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../errors/index.js";
import {
  DARWIN_SEATBELT_OWNERS,
  type ProcessLaunchAuthorization,
  type ProcessResourceLaunchRequest,
} from "../../contract/index.js";
import type { DarwinVouchedAdapter } from "../../launch/index.js";
import type { NativeProcessHostArtifactLease } from "../artifact/index.js";

/** What the helper's environment says about the tree it launches. */
export type HelperLaunch = Pick<
  ProcessResourceLaunchRequest,
  "darwinSeatbelt" | "filesystem" | "readDenials"
> & {
  /** The launch's vendor authorization, when the approved binary runs. */
  readonly authorization?: ProcessLaunchAuthorization;
  readonly owner: Pick<ProcessResourceLaunchRequest["owner"], "kind">;
  /** The adapter of the vouched target the helper launches. */
  readonly target?: DarwinVouchedAdapter;
};

/** A Linux helper's read denials, one absolute path per line. */
export const PROCESS_HOST_READ_DENIALS_VARIABLE = "MAIA_PROCESS_HOST_DENY_READ";

/** A Linux helper's filesystem mode for a tree that runs its own sandbox. */
export const PROCESS_HOST_FILESYSTEM_VARIABLE = "MAIA_PROCESS_HOST_FILESYSTEM";

/**
 * Whether the tree runs its vendor's own filesystem sandbox, which Maia's
 * Landlock filesystem rules would break: bubblewrap must change the mount
 * topology, and Landlock forbids that in any domain that handles filesystem
 * access. That is a Codex Session running the approved Codex binary, a
 * coding Claude Code Session, which asks for the mode, running the approved
 * Claude binary, and a Project command, which asks for it, running the
 * bubblewrap the vouch policy admitted as root's. The Linux helper then keeps
 * Landlock's signal and socket scoping, the cgroup and seccomp; the Node
 * writes the read denials into the vendor's own settings, and bubblewrap's
 * write-protected view stands in for Landlock's write rules.
 */
const runsVendorSandbox = (launch: HelperLaunch): boolean => {
  if (launch.owner.kind === "codex-session")
    return launch.authorization?.codex !== undefined;
  if (launch.filesystem !== "vendor-sandbox") return false;
  return launch.owner.kind === "claude-code-session"
    ? launch.authorization?.claudeCode !== undefined
    : launch.owner.kind === "execution-command" &&
        launch.target === "bubblewrap";
};

/** A macOS helper's Seatbelt profile, which names its parameters alone. */
export const PROCESS_HOST_SEATBELT_PROFILE_VARIABLE =
  "MAIA_PROCESS_HOST_SEATBELT_PROFILE";

/** A macOS helper's Seatbelt parameters, one `KEY=path` per line. */
export const PROCESS_HOST_SEATBELT_PARAMETERS_VARIABLE =
  "MAIA_PROCESS_HOST_SEATBELT_PARAMETERS";

const darwinHelperEnvironment = ({
  darwinSeatbelt,
}: HelperLaunch): Readonly<Record<string, string>> =>
  darwinSeatbelt === undefined
    ? {}
    : {
        [PROCESS_HOST_SEATBELT_PARAMETERS_VARIABLE]: Object.entries(
          darwinSeatbelt.parameters,
        )
          .map(([key, path]) => `${key}=${path}`)
          .join("\n"),
        [PROCESS_HOST_SEATBELT_PROFILE_VARIABLE]: darwinSeatbelt.profile,
      };

/**
 * Helpers start with an empty environment. A Linux helper launching a
 * worker tree gets its read denials or, for a tree with its own sandbox, its
 * filesystem mode here, before the launch frame; a macOS helper launching an
 * ACP tree gets its Seatbelt profile and parameters.
 */
export const helperEnvironment = (
  artifact: Pick<NativeProcessHostArtifactLease, "targetTriple">,
  launch: HelperLaunch,
): Readonly<Record<string, string>> => {
  if (artifact.targetTriple.startsWith("darwin-"))
    return darwinHelperEnvironment(launch);
  if (!artifact.targetTriple.startsWith("linux-")) return {};
  const denials = launch.readDenials ?? [];
  return Object.fromEntries([
    ...(denials.length === 0
      ? []
      : [[PROCESS_HOST_READ_DENIALS_VARIABLE, denials.join("\n")] as const]),
    ...(runsVendorSandbox(launch)
      ? [[PROCESS_HOST_FILESYSTEM_VARIABLE, "vendor-sandbox"] as const]
      : []),
  ]);
};

/** An ACP tree on macOS runs under its Seatbelt profile or never starts. */
export const requireDarwinSeatbelt = (
  artifact: Pick<NativeProcessHostArtifactLease, "targetTriple">,
  request: Pick<HelperLaunch, "darwinSeatbelt" | "owner">,
): Effect.Effect<void, NodeRuntimeError> =>
  artifact.targetTriple.startsWith("darwin-") &&
  DARWIN_SEATBELT_OWNERS.has(request.owner.kind) &&
  request.darwinSeatbelt === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "An ACP tree on macOS needs its Seatbelt profile, so Maia does not start it.",
        ),
      )
    : Effect.void;
