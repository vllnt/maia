/**
 * Unlinking a pull request (T3 row 13). `unlinked_at` marks a link `pr.unlink`
 * ended; the row stays, with its events and receipts, and is never watched.
 * The Session may link the same pull request again, so the one-link-per-target
 * index now covers live links alone.
 */
export const migrationOneHundredTwentyEightSql = `
ALTER TABLE pr_links ADD COLUMN unlinked_at TEXT CHECK (
  unlinked_at IS NULL OR watching = 0
);
DROP INDEX pr_links_by_target;
CREATE UNIQUE INDEX pr_links_by_target
  ON pr_links(session_id, repository COLLATE NOCASE, number)
  WHERE unlinked_at IS NULL;
`;
