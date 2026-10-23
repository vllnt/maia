/**
 * The update policy of an integration authorization: what Node does when a
 * newer vendor build exists. A policy name is lowercase letters, so a later
 * policy needs no rebuild of this table; the revision guards each change.
 */
export const migrationSixtyOneSql = `
ALTER TABLE integration_authorization_revisions
  ADD COLUMN update_policy TEXT NOT NULL DEFAULT 'notify'
  CHECK (length(update_policy) BETWEEN 1 AND 16
    AND update_policy NOT GLOB '*[^a-z]*');

ALTER TABLE integration_authorization_revisions
  ADD COLUMN update_policy_revision INTEGER NOT NULL DEFAULT 0
  CHECK (update_policy_revision >= 0);
`;
