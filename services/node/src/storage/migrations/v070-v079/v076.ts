/**
 * Approval grants of a Project (D-199). `project_session_guards` gains the
 * level at which a coordinator may answer pending approvals: the default is
 * the behaviour before the grant existed (a coordinator answers nothing), so
 * a Project with an old row changes nothing.
 */
export const migrationSeventySixSql = `
ALTER TABLE project_session_guards ADD COLUMN approval_coordinator TEXT NOT NULL
  DEFAULT 'none' CHECK (approval_coordinator IN ('none', 'answer', 'decide'));
`;
