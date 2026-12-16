/** Bounds of coding Session worktrees: Project setup, copies, diff, branch reads and pruning. */
export const sessionWorktreePolicy = {
  /** The person-authored file in the canonical checkout. */
  configPath: ".maia/worktree.json",
  /** The largest ref listing a branch read takes from Git at once. */
  maximumBranchListBytes: 1024 * 1024,
  maximumConfigBytes: 16 * 1024,
  maximumCopies: 32,
  maximumCopyBytes: 1024 * 1024,
  maximumCopyPathBytes: 1024,
  maximumCopyTotalBytes: 8 * 1024 * 1024,
  maximumPatchReadBytes: 1024 * 1024,
  maximumSetupArgumentBytes: 1024,
  maximumSetupArguments: 32,
  /** The largest file the setup command names that the confirmation hashes whole. */
  maximumSetupFileBytes: 1024 * 1024,
  pruneBatch: 16,
  /** Archived worktrees stay this long, so a person can still look. */
  pruneDelayMilliseconds: 60 * 60 * 1000,
  pruneIntervalMilliseconds: 5 * 60 * 1000,
  setupCpuTimeMilliseconds: 60 * 60 * 1000,
  setupMemoryBytes: 8 * 1024 * 1024 * 1024,
  setupOutputTailBytes: 4 * 1024,
  setupProcessCount: 256,
  setupWallTimeMilliseconds: 15 * 60 * 1000,
  /** The sweep removes one worktree at a time, so a hung teardown holds back every later removal this long at most. */
  teardownWallTimeMilliseconds: 5 * 60 * 1000,
} as const;
