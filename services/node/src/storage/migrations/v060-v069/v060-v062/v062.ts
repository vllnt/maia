/**
 * Session effort: the reasoning effort a Session fixed at creation, passed to
 * its vendor executor unchanged. NULL means the vendor default. The protocol
 * bounds the vocabulary per executor kind and the Node refuses an effort the
 * bound account's kind lacks, so this check bounds the shape alone.
 */
export const migrationSixtyTwoSql = `
ALTER TABLE session_executor_bindings ADD COLUMN effort TEXT CHECK (
  effort IS NULL OR (length(effort) BETWEEN 1 AND 16
    AND effort NOT GLOB '*[^a-z]*')
);
`;
