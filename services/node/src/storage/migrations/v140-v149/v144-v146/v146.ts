/** A confirmed tool selection applies after the running turn's saved selection. */
export const migrationOneHundredFortySixSql = `
DROP TRIGGER session_tool_selections_immutable_update;

ALTER TABLE sessions ADD COLUMN tool_selection_revision INTEGER NOT NULL DEFAULT 0
  CHECK (tool_selection_revision >= 0);

ALTER TABLE sessions ADD COLUMN in_flight_tool_selection_json TEXT
  CHECK (in_flight_tool_selection_json IS NULL OR (
    json_valid(in_flight_tool_selection_json)
    AND json_type(in_flight_tool_selection_json) = 'object'
    AND length(CAST(in_flight_tool_selection_json AS BLOB)) <= 4096
  ));
`;
