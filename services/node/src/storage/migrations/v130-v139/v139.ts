/**
 * When a person archived a Project (PROJECT-LIFECYCLE). An archived Project
 * leaves the Project list and takes no new Session; its rows, history and
 * repository binding stay, and restoring it clears the column. NULL is an
 * active Project, as every Project before this version is.
 */
export const migrationOneHundredThirtyNineSql = `
ALTER TABLE projects ADD COLUMN archived_at TEXT
  CHECK (archived_at IS NULL OR length(archived_at) BETWEEN 1 AND 64);
`;
