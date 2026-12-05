/**
 * The model and effort a person or coordinator set on a running Session
 * (`session.settings.set`, EFFORT-SWITCH). The executor binding stays the
 * immutable record of the Session's launch values; a non-NULL column
 * here overrides its value from the next turn on.
 */
export const migrationOneHundredThirtyFiveSql = `
ALTER TABLE sessions ADD COLUMN executor_model TEXT
  CHECK (executor_model IS NULL OR length(executor_model) > 0);
ALTER TABLE sessions ADD COLUMN executor_effort TEXT
  CHECK (executor_effort IS NULL OR executor_effort IN
    ('low', 'medium', 'high', 'xhigh', 'max', 'ultra'));
`;
