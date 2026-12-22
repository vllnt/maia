/**
 * Session titles: set at creation or by a rename, otherwise the first line
 * of the Session's first turn. NULL until one of those happens; Sessions
 * created before this migration stay untitled until renamed. The protocol
 * bounds a title to one line of 1 to 80 UTF-16 code units; this check bounds
 * it in characters and refuses surrounding spaces.
 */
export const migrationFiftyEightSql = `
ALTER TABLE sessions ADD COLUMN title TEXT
  CHECK (
    title IS NULL OR (
      length(title) BETWEEN 1 AND 80
      AND title = trim(title)
      AND instr(title, char(10)) = 0
    )
  );
`;
