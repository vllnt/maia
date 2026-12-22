/**
 * Agent definitions. An Agent names a Project once; every change appends a
 * revision, so a Session fixes the exact revision it started from. A preview
 * holds the one open proof of an actor's command in the two-phase change.
 */
export const migrationSixtyThreeSql = `
CREATE TABLE agents (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT UNIQUE NOT NULL CHECK (
    length(agent_id) = 38 AND substr(agent_id, 1, 6) = 'agent_'
    AND substr(agent_id, 7) NOT GLOB '*[^a-f0-9]*'
  ),
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX agents_project_sequence ON agents(project_id, sequence);

CREATE TABLE agent_revisions (
  agent_id TEXT NOT NULL REFERENCES agents(agent_id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  state TEXT NOT NULL CHECK (state IN ('active', 'disabled')),
  spec_json TEXT NOT NULL CHECK (json_valid(spec_json) AND length(spec_json) <= 65536),
  content_digest TEXT NOT NULL CHECK (
    length(content_digest) = 71 AND substr(content_digest, 1, 7) = 'sha256:'
  ),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (agent_id, revision),
  CHECK (revision > 1 OR state = 'active')
) STRICT, WITHOUT ROWID;

CREATE TRIGGER agent_revisions_advance BEFORE INSERT ON agent_revisions
WHEN NEW.revision <> COALESCE(
  (SELECT MAX(revision) FROM agent_revisions WHERE agent_id = NEW.agent_id), 0
) + 1
BEGIN SELECT RAISE(ABORT, 'Agent revisions advance by one'); END;
CREATE TRIGGER agent_revisions_disabled_final BEFORE INSERT ON agent_revisions
WHEN EXISTS (
  SELECT 1 FROM agent_revisions WHERE agent_id = NEW.agent_id AND state = 'disabled'
)
BEGIN SELECT RAISE(ABORT, 'A disabled Agent stays disabled'); END;
CREATE TRIGGER agent_revisions_after_creation BEFORE INSERT ON agent_revisions
WHEN NEW.updated_at < (SELECT created_at FROM agents WHERE agent_id = NEW.agent_id)
BEGIN SELECT RAISE(ABORT, 'An Agent revision cannot predate the Agent'); END;
CREATE TRIGGER agent_revisions_immutable_update BEFORE UPDATE ON agent_revisions
BEGIN SELECT RAISE(ABORT, 'Agent revisions are immutable'); END;
CREATE TRIGGER agent_revisions_immutable_delete BEFORE DELETE ON agent_revisions
BEGIN SELECT RAISE(ABORT, 'Agent revisions are immutable'); END;
CREATE TRIGGER agents_immutable_update BEFORE UPDATE ON agents
BEGIN SELECT RAISE(ABORT, 'Agents are immutable; a change appends a revision'); END;
CREATE TRIGGER agents_immutable_delete BEFORE DELETE ON agents
BEGIN SELECT RAISE(ABORT, 'Agents are disabled, never deleted'); END;

CREATE TABLE agent_previews (
  actor_id TEXT NOT NULL,
  command_id TEXT NOT NULL,
  proof_digest TEXT UNIQUE NOT NULL,
  preview_json TEXT NOT NULL CHECK (json_valid(preview_json)),
  expires_at TEXT NOT NULL,
  PRIMARY KEY (actor_id, command_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX agent_previews_expiry ON agent_previews(expires_at);

CREATE TABLE session_agents (
  session_id TEXT PRIMARY KEY NOT NULL
    REFERENCES sessions(session_id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  agent_id TEXT NOT NULL,
  agent_revision INTEGER NOT NULL,
  FOREIGN KEY (agent_id, agent_revision)
    REFERENCES agent_revisions(agent_id, revision) ON DELETE RESTRICT
) STRICT, WITHOUT ROWID;
CREATE INDEX session_agents_agent ON session_agents(agent_id);
CREATE TRIGGER session_agents_immutable_update BEFORE UPDATE ON session_agents
BEGIN SELECT RAISE(ABORT, 'A Session keeps the Agent revision it started from'); END;
CREATE TRIGGER session_agents_immutable_delete BEFORE DELETE ON session_agents
BEGIN SELECT RAISE(ABORT, 'A Session keeps the Agent revision it started from'); END;
`;
