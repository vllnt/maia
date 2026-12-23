/**
 * Session labels: the small key/value map a person or a bot sets at creation
 * (owner, lane, goal). One nullable JSON object per
 * Session; a Session without labels keeps NULL, so no existing row changes.
 */
export const migrationSeventyNineSql = `
ALTER TABLE sessions ADD COLUMN labels_json TEXT
CHECK (labels_json IS NULL OR json_type(labels_json) = 'object');
`;
