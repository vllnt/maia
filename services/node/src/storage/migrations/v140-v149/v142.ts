/** A cleared effort overrides the immutable launch binding with the model default. */
export const migrationOneHundredFortyTwoSql = `
ALTER TABLE sessions ADD COLUMN executor_effort_default INTEGER NOT NULL DEFAULT 0
  CHECK (executor_effort_default IN (0, 1));
`;
