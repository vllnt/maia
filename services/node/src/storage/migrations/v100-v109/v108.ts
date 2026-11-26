/**
 * Maia goals (X2b, D-334). A Session's goal gains its state, its numbered
 * definition of done and an optional budget in a named unit. `dod_json`
 * holds the lines in order, each with the evidence reference and the actor
 * that marked it done. A goal written before this migration is `active`,
 * with no line and no budget. `budget_used` counts what the Session spent;
 * once it reaches `budget_limit` the Node moves the goal to `budget`.
 */
export const migrationOneHundredEightSql = `
ALTER TABLE session_goals ADD COLUMN state TEXT NOT NULL DEFAULT 'active'
  CHECK (state IN ('active', 'paused', 'blocked', 'done', 'failed', 'cancelled', 'budget'));
ALTER TABLE session_goals ADD COLUMN dod_json TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(dod_json) AND json_type(dod_json) = 'array' AND json_array_length(dod_json) <= 32);
ALTER TABLE session_goals ADD COLUMN budget_unit TEXT CHECK (budget_unit IS NULL OR budget_unit = 'turns');
ALTER TABLE session_goals ADD COLUMN budget_limit INTEGER
  CHECK ((budget_limit IS NULL) = (budget_unit IS NULL) AND (budget_limit IS NULL OR budget_limit BETWEEN 1 AND 10000));
ALTER TABLE session_goals ADD COLUMN budget_used INTEGER NOT NULL DEFAULT 0
  CHECK (budget_used >= 0 AND (budget_limit IS NULL OR budget_used <= budget_limit));
`;
