/**
 * A Session's parent as SQL over `sessions`. A child has one link: a Session
 * the Node spawned (`session_spawns`), one a Session principal created
 * (`session_lineage`) or a parent a caller named, which may live on another
 * Node (`session_delegations`); a top-level Session has none.
 */
export const sessionParentSql = `COALESCE(
    (SELECT parent_session_id FROM session_lineage
      WHERE session_id = sessions.session_id),
    (SELECT parent_session_id FROM session_spawns
      WHERE child_session_id = sessions.session_id),
    (SELECT parent_session_id FROM session_delegations
      WHERE child_session_id = sessions.session_id))`;

/** A direct child of one Session, through any link: three `?`, all the parent's ID. */
export const childOfSql = `sessions.session_id IN (
    SELECT session_id FROM session_lineage WHERE parent_session_id = ?
    UNION ALL
    SELECT child_session_id FROM session_spawns WHERE parent_session_id = ?
    UNION ALL
    SELECT child_session_id FROM session_delegations WHERE parent_session_id = ?)`;
