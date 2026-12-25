import { createHash } from "node:crypto";

/** The checksum a store records for a migration's SQL. */
export const migrationChecksum = (sql: string): string =>
  createHash("sha256").update(sql).digest("hex");
