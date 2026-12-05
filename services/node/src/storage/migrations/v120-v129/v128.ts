/**
 * The executor's own ID of a turn (G03). Codex names each turn it starts;
 * the Node keeps that ID with the Maia turn, so a history read can name the
 * Maia turn of each native message. Turns from before this version, and
 * turns of an executor that names none, keep it null.
 */
export const migrationOneHundredTwentyEightSql = `
ALTER TABLE session_turns ADD COLUMN native_turn_id TEXT CHECK (
  native_turn_id IS NULL OR length(native_turn_id) BETWEEN 1 AND 256
);
`;
