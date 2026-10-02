export const sqlitePolicy = {
  applicationId: 1_296_124_225,
  busyTimeoutMs: 1000,
  maximumDatabaseBytes: 512 * 1024 * 1024,
  maximumPageBytes: 65_536,
  maximumWalBytes: 64 * 1024 * 1024,
} as const;
