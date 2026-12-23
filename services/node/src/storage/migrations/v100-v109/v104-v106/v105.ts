/**
 * Spawn caps (CAP, D-320). A delegated child records its spawn depth: the
 * spawns between it and the root Session of its tree, which may live on
 * another Node, so the Node can bound the next child without asking another
 * Node. A row written before this migration takes the depth its local chain
 * shows, counting a parent this Node does not hold as a root. The Node's
 * caps live in one row, the stream the journal revises; no row means the
 * defaults at revision 0.
 */
export const migrationOneHundredFiveSql = `
ALTER TABLE session_delegations ADD COLUMN depth INTEGER NOT NULL DEFAULT 1
  CHECK (depth BETWEEN 1 AND 64);
DROP TRIGGER session_delegations_immutable;
WITH RECURSIVE
  links(child, parent) AS (
    SELECT session_id, parent_session_id FROM session_lineage
      WHERE parent_session_id IS NOT NULL
    UNION ALL
    SELECT child_session_id, parent_session_id FROM session_spawns
    UNION ALL
    SELECT child_session_id, parent_session_id FROM session_delegations
  ),
  walk(start, at, hops) AS (
    SELECT child_session_id, parent_session_id, 1 FROM session_delegations
    UNION ALL
    SELECT walk.start, links.parent, walk.hops + 1
      FROM walk JOIN links ON links.child = walk.at
      WHERE walk.hops < 64
  )
UPDATE session_delegations SET depth = (
  SELECT MAX(hops) FROM walk WHERE walk.start = session_delegations.child_session_id
);
CREATE TRIGGER session_delegations_immutable BEFORE UPDATE ON session_delegations
BEGIN SELECT RAISE(ABORT, 'A Session delegation is immutable'); END;
CREATE TABLE session_spawn_caps (
  stream TEXT PRIMARY KEY NOT NULL CHECK (stream = 'node'),
  max_depth INTEGER NOT NULL CHECK (max_depth BETWEEN 1 AND 8),
  max_fan_out INTEGER NOT NULL CHECK (max_fan_out BETWEEN 1 AND 64),
  max_concurrency INTEGER NOT NULL CHECK (max_concurrency BETWEEN 1 AND 64),
  updated_at TEXT NOT NULL
) STRICT;
`;
