export const migrationThirtySixSql = `
CREATE TABLE project_metadata_previews (
  proof_digest TEXT PRIMARY KEY NOT NULL,
  preview_json TEXT NOT NULL CHECK (json_valid(preview_json)),
  expires_at TEXT NOT NULL
) STRICT;
CREATE INDEX project_metadata_previews_expiry ON project_metadata_previews(expires_at);
`;
