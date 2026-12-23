import { migrationOneHundredTwentySql } from "../../v120-v129/index.js";

const replaceExactly = (
  sql: string,
  edit: {
    readonly count: number;
    readonly replacement: string;
    readonly search: string;
  },
): string => {
  if (sql.split(edit.search).length - 1 !== edit.count) {
    throw new TypeError(`Migration 139 cannot find: ${edit.search}`);
  }
  return sql.replaceAll(edit.search, edit.replacement);
};

/** Version 120's text, with its own table and sequence names moved to 139. */
const renameEdits = [
  { count: 22, replacement: "_v139", search: "_v120" },
  {
    count: 4,
    replacement: "migration_one_hundred_thirty_nine_sequences",
    search: "migration_one_hundred_twenty_sequences",
  },
] as const;

const constraintEdits = [
  {
    count: 1,
    replacement:
      "(integration = 'claude-code' AND owner_kind IN ('claude-code-login', 'claude-code-session'))",
    search:
      "(integration = 'claude-code' AND owner_kind IN ('claude-code-session'))",
  },
] as const;

/**
 * Version 139 admits Claude Code's second owner kind, `claude-code-login`,
 * which runs a new account's `claude auth login` under the approved binary.
 * It rebuilds the integration authorization tables as version 120 did, from
 * the same frozen text, so they differ from version 138 in the widened owner
 * kind constraint alone. It changes no row: an approval stays as the owner
 * made it, and covers the sign-in once the owner applies it again.
 */
export const migrationOneHundredThirtyNineSql = [
  ...renameEdits,
  ...constraintEdits,
].reduce(replaceExactly, migrationOneHundredTwentySql);
