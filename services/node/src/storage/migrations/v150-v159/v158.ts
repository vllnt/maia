import { migrationFiftyNineSql } from "../v050-v059/index.js";

const replaceExactly = (
  sql: string,
  edit: {
    readonly count: number;
    readonly replacement: string;
    readonly search: string;
  },
): string => {
  if (sql.split(edit.search).length - 1 !== edit.count) {
    throw new TypeError(`Migration 158 cannot find: ${edit.search}`);
  }
  return sql.replaceAll(edit.search, edit.replacement);
};

const edits = [
  {
    count: 1,
    replacement:
      "CHECK (interpreter_version IN ('24.19.0', '24.22.1', '24.24.0'))",
    search: "CHECK (interpreter_version IN ('24.19.0', '24.22.1'))",
  },
  { count: 19, replacement: "_v158", search: "_v59" },
  {
    count: 4,
    replacement: "migration_one_hundred_fifty_eight_sequences",
    search: "migration_fifty_nine_sequences",
  },
] as const;

/**
 * Version 158 moves the Pi RPC interpreter pin from Node 24.22.1 to 24.24.0,
 * the December 2026 security release. No migration after 59 changed the five
 * Pi RPC authorization tables, so version 59's rebuild runs again with the
 * interpreter-version CHECK widened to the new release: it rebuilds the
 * plan table and the four tables that reference it, copies every row, and
 * keeps the AUTOINCREMENT high-water marks. Stored plans of every earlier
 * pin survive; a new plan must carry the pinned version, which the
 * application enforces.
 */
export const migrationOneHundredFiftyEightSql = edits.reduce(
  replaceExactly,
  migrationFiftyNineSql,
);
