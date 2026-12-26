/**
 * A pinned Session (`session.pin`): `pinned_at` is when a person pinned it,
 * NULL for an unpinned one. The pin belongs to the Session, so every
 * reader sees the same one; unpinning sets it back to NULL.
 */
export const migrationOneHundredTwentyEightSql = `
ALTER TABLE sessions ADD COLUMN pinned_at TEXT;
`;
