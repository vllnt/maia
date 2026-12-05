/**
 * The synced Skills a Session's latest launch got and skipped (D-234), one
 * row per Session, replaced at each launch and absent while the Node holds no
 * synced set. `session.show` reads it; the Session row and its writers stay as
 * they were. The protocol's `sessionSyncedSkillsEffectSchema` stays the
 * precise guard.
 */
export const migrationOneHundredTwentySevenSql = `CREATE TABLE session_synced_skills (
  session_id TEXT PRIMARY KEY NOT NULL
    REFERENCES sessions(session_id) ON DELETE RESTRICT,
  skills_json TEXT NOT NULL CHECK (json_valid(skills_json)),
  recorded_at TEXT NOT NULL
) STRICT;`;
