import { BUBBLEWRAP_PATH } from "../../contract/index.js";
import type { ProcessHostTargetTriple } from "../protocol/index.js";

type SystemTool = {
  readonly adapterVersion: string;
  readonly path: string;
};

/**
 * One row per operating system Maia Node runs workers on. Every row speaks the
 * same process-host protocol; the row says which native helper the Node pairs
 * with, how that helper contains a process tree, and which local integrations
 * the platform supports.
 */
export type NativeHostPlatform = {
  /** The Linux bubblewrap that Project setup scripts and routine prechecks run in, at its one absolute path. */
  readonly bwrapTool?: SystemTool;
  /**
   * `hard`: the kernel bounds the whole tree (Linux cgroup v2, Windows Job
   * Object), so every owner runs under hard containment, except a person's
   * Terminal on Linux. `cooperative`: the macOS compatibility tiers of ADR-009.
   */
  readonly containment: "cooperative" | "hard";
  /** The Linux `systemd-creds` tool, the one helper the credentials secret store runs. */
  readonly credsTool?: SystemTool;
  /** Spawns the helper with the approved target on fd 4 (POSIX hosts). */
  readonly posixHelper: boolean;
  /** The macOS `security` tool, the one helper the Keychain secret store runs. */
  readonly securityTool?: SystemTool;
  /** The system Git that repository inspection runs, with its adapter version. */
  readonly systemGit?: SystemTool;
  /** The helper binary target the Node embeds and verifies at startup. */
  readonly targetTriple: ProcessHostTargetTriple;
  /** A person can approve Codex and Claude Code executables, and Maia launches them. */
  readonly vendorIntegrations: boolean;
};

const platforms: readonly (NativeHostPlatform & {
  readonly architecture: string;
  readonly platform: NodeJS.Platform;
})[] = [
  {
    architecture: "arm64",
    containment: "cooperative",
    platform: "darwin",
    posixHelper: true,
    securityTool: {
      adapterVersion: "apple-security-v1",
      path: "/usr/bin/security",
    },
    systemGit: { adapterVersion: "apple-system-git-v1", path: "/usr/bin/git" },
    targetTriple: "darwin-arm64",
    vendorIntegrations: true,
  },
  {
    architecture: "x64",
    bwrapTool: {
      adapterVersion: "linux-bubblewrap-v1",
      path: BUBBLEWRAP_PATH,
    },
    containment: "hard",
    credsTool: {
      adapterVersion: "linux-systemd-creds-v1",
      path: "/usr/bin/systemd-creds",
    },
    platform: "linux",
    posixHelper: true,
    systemGit: { adapterVersion: "linux-system-git-v1", path: "/usr/bin/git" },
    targetTriple: "linux-x64",
    vendorIntegrations: true,
  },
  {
    architecture: "x64",
    containment: "hard",
    platform: "win32",
    posixHelper: false,
    targetTriple: "win32-x64",
    vendorIntegrations: false,
  },
];

/** The platform row for an OS and CPU, if Maia supports workers there. */
export const nativeHostPlatformFor = (
  platform: NodeJS.Platform,
  architecture: string,
): NativeHostPlatform | undefined =>
  platforms.find(
    (row) => row.platform === platform && row.architecture === architecture,
  );

/** The row for the running process. */
export const currentNativeHostPlatform = (): NativeHostPlatform | undefined =>
  nativeHostPlatformFor(process.platform, process.arch);

/** The row for a helper target, when it matches this machine. */
export const nativeHostPlatformForTarget = (
  targetTriple: ProcessHostTargetTriple,
  runtime: {
    readonly architecture: string;
    readonly platform: NodeJS.Platform;
  },
): NativeHostPlatform | undefined => {
  const row = nativeHostPlatformFor(runtime.platform, runtime.architecture);
  return row?.targetTriple === targetTriple ? row : undefined;
};

/**
 * Whether the helper built for this target bounds every tree in the kernel.
 * A target without a row gets no hard containment.
 */
export const hardContainmentTarget = (
  targetTriple: ProcessHostTargetTriple,
): boolean =>
  platforms.find((row) => row.targetTriple === targetTriple)?.containment ===
  "hard";
