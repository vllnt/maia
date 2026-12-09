/**
 * SQL that writes rows into a schema from before a vocabulary rename, for
 * tests that seed an older database and migrate it. These tables and columns
 * still carry their old names at that version, so the vocabulary guard skips
 * this file (`scripts/quality/vocabulary.mjs`).
 */

/**
 * One ready canonical checkout folder at schema 8 to 150, when the table was
 * `workspace_checkouts`.
 * @param input - the folder's identifiers, path and timestamps
 * @returns the `INSERT` statement
 */
export const legacyCheckoutFolderInsertSql = (input: {
  readonly id: string;
  readonly locationId: string;
  readonly path: string;
  readonly recordedAt: string;
  readonly repositoryId: string;
  readonly revision: string;
  readonly workspaceId: string;
}): string => `
INSERT INTO workspace_checkouts(checkout_id, workspace_id, repository_id,
  role, location_id, path, path_key, checkout_mode, branch, base_revision,
  head_revision, dirty, ownership_kind, cleanup_policy, creation_receipt_id,
  state, revision, created_at, updated_at)
VALUES ('${input.id}', '${input.workspaceId}', '${input.repositoryId}',
  'primary', '${input.locationId}', '${input.path}', '${input.path}',
  'canonical', 'main', '${input.revision}', '${input.revision}', 0,
  'canonical', 'never', NULL, 'ready', 1, '${input.recordedAt}',
  '${input.recordedAt}');
`;
