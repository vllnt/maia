export const configurationPolicy = {
  maximumAggregateBytes: 1024 * 1024,
  maximumBackupBytes: 10 * 1024 * 1024,
  maximumBackupDirectoryEntries: 64,
  maximumBackups: 20,
  maximumDiscoveryAliases: 4,
  maximumFileBytes: 128 * 1024,
  maximumFiles: 64,
  maximumIncludeDepth: 8,
  maximumManifestBytes: 4096,
  maximumPathBytes: 4096,
  maximumWritableDirectoryEntries: 128,
  writeLatencyP95BudgetMs: 50,
} as const;
