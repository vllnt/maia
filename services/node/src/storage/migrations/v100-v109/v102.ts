/**
 * Secret requests (SEC, D-314). An inbox item can now be a `secret_request`:
 * a Session asked for a secret by name, and `secret_name` holds that name and
 * nothing else, so no card holds a value. SQLite cannot relax a table
 * constraint, so this migration rebuilds `inbox_items` with the new kind and
 * column and keeps every row. A Session asks, so the item names its
 * Session. The partial index serves the two reads of open requests: the count
 * a Session holds and the cards a stored secret settles.
 */
export const migrationOneHundredTwoSql = `
CREATE TABLE inbox_items_v102 (
  item_id TEXT PRIMARY KEY CHECK (item_id GLOB 'inbox_[0-9a-f]*' AND length(item_id) = 38),
  principal_id TEXT NOT NULL CHECK (length(principal_id) BETWEEN 1 AND 128),
  kind TEXT NOT NULL CHECK (
    kind IN ('approval', 'confirmation', 'failed_turn', 'finished_session', 'question', 'secret_request')
  ),
  state TEXT NOT NULL CHECK (state IN ('open', 'settled', 'snoozed')),
  approval_id TEXT,
  session_id TEXT,
  turn_id TEXT,
  snoozed_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  secret_name TEXT CHECK (
    secret_name IS NULL OR (
      length(secret_name) BETWEEN 1 AND 64
      AND secret_name GLOB '[A-Za-z]*' AND secret_name NOT GLOB '*[^A-Za-z0-9_.-]*'
    )
  ),
  CHECK ((state = 'snoozed') = (snoozed_until IS NOT NULL)),
  CHECK ((kind IN ('approval', 'question')) = (approval_id IS NOT NULL)),
  CHECK ((kind = 'secret_request') = (secret_name IS NOT NULL)),
  CHECK (kind <> 'secret_request' OR session_id IS NOT NULL)
) STRICT;

INSERT INTO inbox_items_v102(item_id, principal_id, kind, state, approval_id,
  session_id, turn_id, snoozed_until, created_at, updated_at)
SELECT item_id, principal_id, kind, state, approval_id, session_id, turn_id,
  snoozed_until, created_at, updated_at FROM inbox_items;

DROP TABLE inbox_items;
ALTER TABLE inbox_items_v102 RENAME TO inbox_items;

CREATE UNIQUE INDEX inbox_items_by_approval ON inbox_items(approval_id)
  WHERE approval_id IS NOT NULL;
CREATE UNIQUE INDEX inbox_items_by_turn ON inbox_items(kind, session_id, turn_id)
  WHERE kind IN ('failed_turn', 'finished_session');
CREATE INDEX inbox_items_by_principal
  ON inbox_items(principal_id, state, created_at DESC, item_id DESC);
CREATE INDEX inbox_items_secret_requests_open
  ON inbox_items(secret_name)
  WHERE kind = 'secret_request' AND state <> 'settled';
`;
