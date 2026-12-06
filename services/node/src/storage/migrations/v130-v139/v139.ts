/**
 * The Node's MCP server registry and each Session's tool selection (T3 row
 * 24). A person adds a server by name with a confirmed change; a removal
 * keeps the row as evidence, and adding the name again revives it at the next
 * revision. A record holds no secret. A preview holds the one open proof of
 * an actor's command. A Session's selection keeps the tool groups and server
 * names it started with, NULL where it chose none; the Node resolves the
 * names against the registry at each launch.
 */
export const migrationOneHundredThirtyNineSql = `
CREATE TABLE mcp_servers (
  name TEXT PRIMARY KEY NOT NULL CHECK (
    length(name) BETWEEN 1 AND 32 AND name GLOB '[a-z]*'
    AND name NOT GLOB '*[^a-z0-9_-]*' AND name NOT GLOB 'maia*'
  ),
  actor_id TEXT NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 128),
  transport_json TEXT NOT NULL CHECK (
    json_valid(transport_json) AND length(CAST(transport_json AS BLOB)) <= 65536
  ),
  state TEXT NOT NULL CHECK (state IN ('active', 'removed')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE mcp_server_previews (
  actor_id TEXT NOT NULL,
  command_id TEXT NOT NULL,
  proof_digest TEXT UNIQUE NOT NULL,
  preview_json TEXT NOT NULL CHECK (json_valid(preview_json)),
  expires_at TEXT NOT NULL,
  PRIMARY KEY (actor_id, command_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX mcp_server_previews_expiry ON mcp_server_previews(expires_at);

CREATE TABLE session_tool_selections (
  session_id TEXT PRIMARY KEY NOT NULL
    REFERENCES sessions(session_id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  tools_json TEXT CHECK (tools_json IS NULL OR (
    json_valid(tools_json) AND json_type(tools_json) = 'array'
    AND length(tools_json) <= 1024
  )),
  mcp_servers_json TEXT CHECK (mcp_servers_json IS NULL OR (
    json_valid(mcp_servers_json) AND json_type(mcp_servers_json) = 'array'
    AND length(mcp_servers_json) <= 1024
  )),
  CHECK (tools_json IS NOT NULL OR mcp_servers_json IS NOT NULL)
) STRICT, WITHOUT ROWID;
CREATE TRIGGER session_tool_selections_immutable_update
BEFORE UPDATE ON session_tool_selections
BEGIN SELECT RAISE(ABORT, 'A Session keeps the tool selection it started with'); END;
`;
