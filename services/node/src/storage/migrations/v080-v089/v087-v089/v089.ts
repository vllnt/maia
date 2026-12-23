/**
 * GitHub pull requests through a GitHub App Connection (PR1, D-121, D-233).
 * `github_connections` holds an App installation without its private key,
 * which lives in the Node's secret store. `pr_links` is a Session's pull
 * request: its grant to wake the Session (`watching`, `allowed_authors_json`,
 * revision-guarded) beside what the Node last read (`observation_json`,
 * `poll_error`), which a poll rewrites without a revision. `pr_events`
 * remembers each event the Node has acted on, so one event wakes a Session
 * once: a failed check run, a conflict at a head commit or a comment.
 */
export const migrationEightyNineSql = `
CREATE TABLE github_connections (
  connection_id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  app_id INTEGER NOT NULL CHECK (app_id >= 1),
  installation_id INTEGER NOT NULL CHECK (installation_id >= 1),
  state TEXT NOT NULL CHECK (state IN ('active', 'revoked')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE pr_links (
  link_id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES github_connections(connection_id) ON DELETE RESTRICT,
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
CREATE UNIQUE INDEX pr_links_by_target ON pr_links(session_id, repository COLLATE NOCASE, number);
CREATE INDEX pr_links_watched ON pr_links(connection_id) WHERE watching = 1;
CREATE TABLE pr_events (
  link_id TEXT NOT NULL REFERENCES pr_links(link_id) ON DELETE RESTRICT,
  event_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('check_failed', 'comment', 'conflict')),
  wake TEXT NOT NULL CHECK (wake IN ('delivered', 'skipped')),
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (link_id, event_key)
) STRICT, WITHOUT ROWID;
`;
