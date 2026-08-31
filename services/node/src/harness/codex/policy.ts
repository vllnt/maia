export const codexProbePolicy = {
  handshakeDeadline: "2 seconds",
  maximumOutputBytes: 64 * 1024,
  maximumOutputChunks: 256,
  maximumOutputRecords: 32,
  maximumTurnOutputBytes: 512 * 1024,
  maximumTurnOutputChunks: 2048,
  maximumTurnOutputRecords: 1024,
  sessionActivationDeadline: "5 seconds",
  supportedExecutableVersion: "0.147.0",
  turnCompletionDeadline: "60 minutes",
  turnStartDeadline: "5 seconds",
} as const;

export const isCodexProbePlatformSupported = (
  platform: NodeJS.Platform,
): boolean => platform === "darwin" || platform === "linux";
