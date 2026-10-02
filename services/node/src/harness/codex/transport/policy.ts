export const codexProbePolicy = {
  handshakeDeadline: "2 seconds",
  maximumIdleOutputBytes: 512 * 1024,
  maximumIdleOutputChunks: 2048,
  maximumIdleOutputRecords: 1024,
  maximumOutputBytes: 64 * 1024,
  maximumOutputChunks: 256,
  maximumOutputRecords: 32,
  supportedExecutableVersion: "0.147.0",
} as const;

export const isCodexProbePlatformSupported = (
  platform: NodeJS.Platform,
): boolean => platform === "darwin" || platform === "linux";
