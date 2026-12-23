import { createHash } from "node:crypto";

import { NODE_BUNDLE_FILES } from "../../../bundle/index.js";
import { SYSTEM_PATH } from "../assessment/index.js";

export const PLAN_SCHEMA = "maia.remote-install-plan/v1";

/** Where an install lives and the profile it serves when the caller names neither. */
export const DEFAULT_INSTALL_ROOT = "~/.maia";

export const DEFAULT_INSTALL_PROFILE = "default";

export const DEFAULT_KEEP_RELEASES = 3;

export const MAX_KEEP_RELEASES = 8;

export const MIN_KEEP_RELEASES = 2;

export const DISK_HEADROOM_BYTES = 256 * 1024 * 1024;

/** The file the unit runs; it loads `MAIN_FILE` beside it (see `NODE_BUNDLE_FILES`). */
export const BUNDLE_FILE = NODE_BUNDLE_FILES.launcher;

export const MAIN_FILE = NODE_BUNDLE_FILES.main;

/** The `@maiaos/cli` bundle in the release, run by the `bin/maia` launcher. */
export const CLI_FILE = "maia.mjs";

/** The launcher worker MCP finds on the unit's PATH: the release's `bin/` holds it alone. */
export const CLI_LAUNCHER = "bin/maia";

/** The link the unit and the bridge run through; one rename moves it to another release. */
export const CURRENT_LINK = "current";

/** The release's own entry script: its environment and runtime, then the bundle. */
export const LAUNCH_FILE = "launch";

export const HELPER_FILE = "maia-process-host-linux-x64";

export const RUNTIME_FILE = "node";

export const CHECKSUM_FILE = "SHA256SUMS";

/** Where the bundle resolves `@maiaos/agent/managed-worker` from. */
export const AGENT_DIRECTORY = "node_modules/@maiaos/agent";

/** Where the bundle finds the local panel's build: `panel/` beside it. */
export const PANEL_DIRECTORY = "panel";

export const sha256 = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

export const runtimeBinFor = (root: string, runtimeId: string): string =>
  `${root}/runtime/${runtimeId}/bin`;

/** The release's own `bin/`: its `maia` launcher and nothing else. */
export const releaseBinFor = (root: string, releaseId: string): string =>
  `${root}/versions/${releaseId}/bin`;

/**
 * The release's `bin/` first, so worker MCP launches the CLI of the running
 * release, then the pinned executor directories, the release's runtime and
 * the system directories, never the user's login PATH.
 */
export const unitPath = (input: {
  readonly pathDirectories?: readonly string[];
  readonly releaseId: string;
  readonly root: string;
  readonly runtimeId: string;
}): string =>
  [
    ...new Set([
      releaseBinFor(input.root, input.releaseId),
      ...(input.pathDirectories ?? []),
      runtimeBinFor(input.root, input.runtimeId),
      ...SYSTEM_PATH,
    ]),
  ].join(":");
