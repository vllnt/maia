/**
 * Why the process host failed a Terminal (`LiveTerminalFailure`): the step
 * that failed and the host's words, as a JSON object beside the cleanup
 * reason. NULL is a Terminal with no such reason, as every Terminal stored
 * before this version is. An unknown cleanup alone carries one.
 */
export const migrationOneHundredFiftySixSql = `
ALTER TABLE terminal_live_sessions ADD COLUMN cleanup_failure TEXT
  CHECK (cleanup_failure IS NULL OR (
    json_valid(cleanup_failure) AND json_type(cleanup_failure) = 'object'
    AND length(CAST(cleanup_failure AS BLOB)) <= 4096));
`;
