import type { InstalledHarnessId } from "./catalog.js";

export const installedHarnessDetectionPolicy = {
  maximumConcurrentProbes: 2,
  maximumEnvironmentEntries: 6,
  maximumPathBytes: 16 * 1024,
  maximumPathEntries: 64,
  maximumProbeOutputBytes: 4 * 1024,
  maximumProbeProcessCount: 4,
  maximumVersionBytes: 256,
  perProbeDeadline: "2 seconds",
  perProbeDeadlineMilliseconds: 2000,
  totalDeadline: "7 seconds",
} as const;

export const installedHarnessInventoryPolicy = {
  maximumCandidateChecks:
    installedHarnessDetectionPolicy.maximumPathEntries * 6,
  maximumConcurrentResolutions:
    installedHarnessDetectionPolicy.maximumConcurrentProbes,
  maximumPathBytes: installedHarnessDetectionPolicy.maximumPathBytes,
  maximumPathEntries: installedHarnessDetectionPolicy.maximumPathEntries,
  totalDeadline: "3 seconds",
  totalDeadlineMilliseconds: 3000,
} as const;

export const isInstalledHarnessDetectionPlatformSupported = (
  platform: NodeJS.Platform,
): boolean => platform === "darwin" || platform === "linux";

export const installedHarnessProbeEnvironment = (
  controlledPath: string,
  harnessId: InstalledHarnessId,
): Readonly<NodeJS.ProcessEnv> =>
  Object.fromEntries([
    ["CI", "1"],
    ["LANG", "C"],
    ["LC_ALL", "C"],
    ["NO_COLOR", "1"],
    ["PATH", controlledPath],
    ...(harnessId === "cursor"
      ? ([["NODE_COMPILE_CACHE", "/dev/null"]] as const)
      : []),
  ]);
