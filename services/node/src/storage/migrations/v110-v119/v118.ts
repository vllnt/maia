/**
 * Pull requests without a GitHub App (D-461). A link may name no Connection:
 * the Node reads it through the host's own signed-in `gh` CLI. A poll also
 * raises passing checks, a merge, a close and deciding reviews. SQLite cannot
 * relax a column or a constraint in place, so this migration rebuilds
 * `pr_links` and `pr_events` and keeps every row. The new tables take their
 * final names by rename, which carries the event table's reference to the
 * links with it; no other table or view names either one.
 */
export const migrationOneHundredEighteenSql = `
CREATE TABLE pr_links_v118 (
  link_id TEXT PRIMARY KEY,
  connection_id TEXT REFERENCES github_connections(connection_id) ON DELETE RESTRICT,
  session_id TEXT NOT NULL,
  repository TEXT NOT NULL,
  number INTEGER NOT NULL CHECK (number >= 1),
  allowed_authors_json TEXT NOT NULL,
  watching INTEGER NOT NULL CHECK (watching IN (0, 1)),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  observation_json TEXT,
  poll_error TEXT CHECK (
    poll_error IN ('not_found', 'rate_limited', 'unauthorized', 'unavailable')
  )
) STRICT;
INSERT INTO pr_links_v118(link_id, connection_id, session_id, repository, number,
  allowed_authors_json, watching, revision, created_at, updated_at,
  observation_json, poll_error)
SELECT link_id, connection_id, session_id, repository, number,
  allowed_authors_json, watching, revision, created_at, updated_at,
  observation_json, poll_error FROM pr_links;

CREATE TABLE pr_events_v118 (
  link_id TEXT NOT NULL REFERENCES pr_links_v118(link_id) ON DELETE RESTRICT,
  event_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (
    'check_failed', 'checks_passed', 'closed', 'comment', 'conflict',
    'merged', 'review_approved', 'review_changes_requested'
  )),
  wake TEXT NOT NULL CHECK (wake IN ('delivered', 'skipped')),
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (link_id, event_key)
) STRICT, WITHOUT ROWID;
INSERT INTO pr_events_v118(link_id, event_key, kind, wake, recorded_at)
SELECT link_id, event_key, kind, wake, recorded_at FROM pr_events;

DROP TABLE pr_events;
DROP TABLE pr_links;
ALTER TABLE pr_links_v118 RENAME TO pr_links;
ALTER TABLE pr_events_v118 RENAME TO pr_events;

CREATE UNIQUE INDEX pr_links_by_target ON pr_links(session_id, repository COLLATE NOCASE, number);
CREATE INDEX pr_links_watched ON pr_links(connection_id) WHERE watching = 1;
`;
