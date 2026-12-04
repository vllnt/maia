/**
 * What a Project's Session browsers may reach (BROWSER-1): `public`
 * addresses only, the default every existing guard keeps, or also `private`
 * ones. A person sets it with the guard's preview and confirmation.
 */
export const migrationOneHundredTwentyOneSql = `
ALTER TABLE project_session_guards ADD COLUMN browser_network TEXT NOT NULL
  DEFAULT 'public' CHECK (browser_network IN ('public', 'private'));
`;
