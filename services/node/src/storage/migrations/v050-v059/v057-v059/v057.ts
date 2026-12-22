/**
 * Where a started vendor launch's process tree lives, so a Node that restarts
 * after a crash can prove that tree ended before it frees the integration: a
 * JSON record (a macOS process group, or the Linux cgroup parent of its tree)
 * written with `started`. NULL for permits started before this migration, by
 * a host that records nothing, or never started; recovery fences those.
 */
export const migrationFiftySevenSql = `
ALTER TABLE integration_authorization_permits ADD COLUMN containment_json TEXT
  CHECK (
    containment_json IS NULL OR (
      process_tree_id IS NOT NULL
      AND json_valid(containment_json)
      AND json_type(containment_json) = 'object'
      AND length(CAST(containment_json AS BLOB)) <= 4352
    )
  );
`;
