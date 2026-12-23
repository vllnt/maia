/**
 * Session start directories. A Session may start in a folder of its
 * Workspace instead of the Workspace root; the column holds the path as asked,
 * relative to the Workspace root (or to the Session's worktree) or absolute
 * inside the root, or NULL for the root. The Node checks the path against the
 * root each time the Session launches. The protocol limits the path in bytes;
 * this check counts characters and bounds the column.
 */
export const migrationSeventySql = `
ALTER TABLE sessions ADD COLUMN start_directory TEXT
  CHECK (
    start_directory IS NULL OR (
      length(start_directory) BETWEEN 1 AND 4096
      AND instr(start_directory, char(0)) = 0
    )
  );
`;
