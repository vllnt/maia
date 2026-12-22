/**
 * A person's inbox (IN1, D-279). `inbox_items` is what waits for one
 * principal on this Node: a harness approval or question, a confirmation, a
 * failed turn or a finished Session. An item names its source by ID and holds
 * no text. Its revision is the journal's revision of the `inbox_item`,
 * not a column. `approval_id` is unique, so one request makes one item, and a
 * turn makes one `failed_turn` or `finished_session` item. `snoozed_until`
 * hides an item until that time; the item then reads `open` again.
 */
export const migrationNinetyFiveSql = `
CREATE TABLE inbox_items (
  item_id TEXT PRIMARY KEY CHECK (item_id GLOB 'inbox_[0-9a-f]*' AND length(item_id) = 38),
  principal_id TEXT NOT NULL CHECK (length(principal_id) BETWEEN 1 AND 128),
  kind TEXT NOT NULL CHECK (
    kind IN ('approval', 'confirmation', 'failed_turn', 'finished_session', 'question')
  ),
  state TEXT NOT NULL CHECK (state IN ('open', 'settled', 'snoozed')),
  approval_id TEXT,
  session_id TEXT,
  turn_id TEXT,
  snoozed_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((state = 'snoozed') = (snoozed_until IS NOT NULL)),
  CHECK ((kind IN ('approval', 'question')) = (approval_id IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX inbox_items_by_approval ON inbox_items(approval_id)
  WHERE approval_id IS NOT NULL;
CREATE UNIQUE INDEX inbox_items_by_turn ON inbox_items(kind, session_id, turn_id)
  WHERE kind IN ('failed_turn', 'finished_session');
CREATE INDEX inbox_items_by_principal
  ON inbox_items(principal_id, state, created_at DESC, item_id DESC);
`;
