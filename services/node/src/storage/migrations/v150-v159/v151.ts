/**
 * The vocabulary rename, section 1: the folder of one repository inside a
 * Workspace, stored as `workspace_checkouts`, becomes a checkout folder, so
 * "checkout" is free for the next step. The table, its `checkout_id` and
 * `checkout_mode` columns, the `checkout_id` columns that point at it and its
 * indexes take the new names; SQLite carries the foreign keys and the partial
 * index along. The keys stored JSON spells the same way follow: the receipts
 * of `project.register` and `workspace.repository.attach` keep their folder as
 * `checkoutFolder`, and a journal payload names it `checkoutFolderId`. In valid
 * JSON a quoted name followed by a colon is a key, never a value, so the
 * replace leaves values alone. Stored IDs keep their `checkout_` prefix, and
 * the journal's byte count follows the rewritten payloads.
 */
export const migrationOneHundredFiftyOneSql = `
ALTER TABLE workspace_checkouts RENAME TO checkout_folders;
ALTER TABLE checkout_folders RENAME COLUMN checkout_id TO checkout_folder_id;
ALTER TABLE checkout_folders RENAME COLUMN checkout_mode TO folder_mode;
ALTER TABLE execution_instances RENAME COLUMN checkout_id TO checkout_folder_id;
ALTER TABLE execution_worktree_identities
  RENAME COLUMN checkout_id TO checkout_folder_id;
ALTER TABLE execution_worktree_operations
  RENAME COLUMN checkout_id TO checkout_folder_id;

DROP INDEX workspace_checkouts_workspace_sequence;
CREATE INDEX checkout_folders_workspace_sequence
ON checkout_folders (workspace_id, sequence);
DROP INDEX workspace_checkouts_one_primary;
CREATE UNIQUE INDEX checkout_folders_one_primary
ON checkout_folders (workspace_id) WHERE role = 'primary';
DROP INDEX workspace_checkouts_repository;
CREATE INDEX checkout_folders_repository
ON checkout_folders (repository_id, sequence);
DROP INDEX workspace_checkouts_one_live_worktree_branch;
CREATE UNIQUE INDEX checkout_folders_one_live_worktree_branch
ON checkout_folders (repository_id, branch)
WHERE folder_mode = 'git-worktree'
  AND state IN ('provisioning', 'ready', 'removing');

UPDATE command_receipts
SET result_json = replace(result_json, '"checkout":', '"checkoutFolder":')
WHERE method IN ('project.register', 'workspace.repository.attach');
UPDATE command_receipts
SET result_json = replace(result_json, '"checkoutId":', '"checkoutFolderId":')
WHERE instr(result_json, '"checkoutId":') > 0;

UPDATE event_journal_meta
SET payload_bytes = payload_bytes + coalesce((
  SELECT sum(
    length(CAST(replace(payload_json, '"checkoutId":', '"checkoutFolderId":') AS BLOB))
    - length(CAST(payload_json AS BLOB))
  )
  FROM domain_events
  WHERE instr(payload_json, '"checkoutId":') > 0
), 0);
UPDATE domain_events
SET payload_json = replace(payload_json, '"checkoutId":', '"checkoutFolderId":')
WHERE instr(payload_json, '"checkoutId":') > 0;
`;
