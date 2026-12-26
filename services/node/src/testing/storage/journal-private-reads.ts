import { constants } from "node:sqlite";

import { journalCountDeleteTrigger } from "../../storage/migrations/v070-v079/index.js";

/** The arguments SQLite passes to an authorizer: action, two names, database, trigger. */
type AuthorizerArguments = readonly [
  number,
  null | string | undefined,
  null | string | undefined,
  null | string | undefined,
  null | string | undefined,
];

/**
 * True for a read of a journal column that readers must not touch. The journal's own
 * delete trigger reads the payload to keep its byte counter, so that trigger
 * may read when a test deletes rows to simulate retention.
 */
export const isPrivateJournalRead = (
  [action, table, column, , trigger]: AuthorizerArguments,
  columns: readonly string[] = ["payload_json", "command_id"],
): boolean =>
  action === constants.SQLITE_READ &&
  table === "domain_events" &&
  trigger !== journalCountDeleteTrigger &&
  columns.includes(column ?? "");
