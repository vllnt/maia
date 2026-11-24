/**
 * A Session's parent as SQL over `sessions`. A child has one link: a Session
 * the Node spawned (`session_spawns`) or one a Session principal created
 * (`session_lineage`), never both; a top-level Session has neither.
 */
export const sessionParentSql = `COALESCE(
    (SELECT parent_session_id FROM session_lineage
      WHERE session_id = sessions.session_id),
    (SELECT parent_session_id FROM session_spawns
      WHERE child_session_id = sessions.session_id))`;

/** A direct child of one Session, through either link: two `?`, both the parent's ID. */
export const childOfSql = `sessions.session_id IN (
    SELECT session_id FROM session_lineage WHERE parent_session_id = ?
    UNION ALL
    SELECT child_session_id FROM session_spawns WHERE parent_session_id = ?)`;
