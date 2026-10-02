import {
  MAX_ORCHESTRATION_DIRECT_DEPENDENCIES,
  MAX_ORCHESTRATION_TASK_OBJECTIVE_BYTES,
  MAX_ORCHESTRATION_TASKS_PER_RUN,
  MAX_RUN_LEDGER_EVIDENCE_BYTES,
  MAX_RUN_LEDGER_FAILED_DISPATCHES,
} from "@maiaos/protocol";

/**
 * The Run ledger over executor Sessions (S19). The local-v1 terminal Run
 * tables keep their shape: their NOT NULL terminal, single attempt and
 * RESTRICT foreign keys (also from execution placements and relocations)
 * cannot hold Session dispatches without rebuilding them. A Task's state is
 * never stored; reads derive it from its dispatches and dependencies.
 */
export const migrationFortySixSql = `
CREATE TABLE run_ledgers (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT UNIQUE NOT NULL CHECK (length(run_id) BETWEEN 5 AND 128),
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE RESTRICT,
  task_count INTEGER NOT NULL CHECK (
    task_count BETWEEN 1 AND ${String(MAX_ORCHESTRATION_TASKS_PER_RUN)}
  ),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX run_ledgers_workspace_sequence ON run_ledgers(workspace_id, sequence);

CREATE TABLE run_ledger_tasks (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT UNIQUE NOT NULL CHECK (length(task_id) BETWEEN 6 AND 128),
  run_id TEXT NOT NULL REFERENCES run_ledgers(run_id) ON DELETE RESTRICT,
  client_key TEXT NOT NULL CHECK (length(client_key) BETWEEN 1 AND 64),
  objective TEXT NOT NULL CHECK (
    length(CAST(objective AS BLOB)) BETWEEN 1 AND ${String(MAX_ORCHESTRATION_TASK_OBJECTIVE_BYTES)}
  ),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (run_id, client_key),
  UNIQUE (run_id, task_id)
) STRICT;
CREATE INDEX run_ledger_tasks_run_sequence ON run_ledger_tasks(run_id, sequence);

CREATE TABLE run_ledger_task_dependencies (
  run_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  dependency_task_id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (
    position BETWEEN 0 AND ${String(MAX_ORCHESTRATION_DIRECT_DEPENDENCIES - 1)}
  ),
  PRIMARY KEY (task_id, dependency_task_id),
  UNIQUE (task_id, position),
  CHECK (task_id <> dependency_task_id),
  FOREIGN KEY (run_id, task_id)
    REFERENCES run_ledger_tasks(run_id, task_id) ON DELETE RESTRICT,
  FOREIGN KEY (run_id, dependency_task_id)
    REFERENCES run_ledger_tasks(run_id, task_id) ON DELETE RESTRICT
) STRICT, WITHOUT ROWID;
CREATE INDEX run_ledger_task_dependencies_dependency
ON run_ledger_task_dependencies(dependency_task_id);

CREATE TABLE run_ledger_dispatches (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  dispatch_id TEXT UNIQUE NOT NULL CHECK (length(dispatch_id) BETWEEN 10 AND 128),
  run_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (
    ordinal BETWEEN 1 AND ${String(MAX_RUN_LEDGER_FAILED_DISPATCHES)}
  ),
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE RESTRICT,
  turn_id TEXT UNIQUE NOT NULL REFERENCES session_turns(turn_id) ON DELETE RESTRICT,
  state TEXT NOT NULL CHECK (state IN ('active', 'succeeded', 'failed')),
  settled_turn_id TEXT REFERENCES session_turns(turn_id) ON DELETE RESTRICT,
  evidence TEXT CHECK (
    evidence IS NULL OR
    length(CAST(evidence AS BLOB)) BETWEEN 1 AND ${String(MAX_RUN_LEDGER_EVIDENCE_BYTES)}
  ),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (state = 'active' AND settled_turn_id IS NULL AND evidence IS NULL) OR
    (state IN ('succeeded', 'failed') AND settled_turn_id IS NOT NULL AND
      evidence IS NOT NULL)
  ),
  UNIQUE (task_id, ordinal),
  FOREIGN KEY (run_id, task_id)
    REFERENCES run_ledger_tasks(run_id, task_id) ON DELETE RESTRICT
) STRICT;
CREATE UNIQUE INDEX run_ledger_dispatches_one_active_per_task
ON run_ledger_dispatches(task_id) WHERE state = 'active';
CREATE UNIQUE INDEX run_ledger_dispatches_one_success_per_task
ON run_ledger_dispatches(task_id) WHERE state = 'succeeded';
CREATE UNIQUE INDEX run_ledger_dispatches_one_active_per_session
ON run_ledger_dispatches(session_id) WHERE state = 'active';

CREATE TRIGGER run_ledgers_immutable BEFORE UPDATE ON run_ledgers
BEGIN SELECT RAISE(ABORT, 'A Run ledger is immutable'); END;
CREATE TRIGGER run_ledger_tasks_identity_immutable
BEFORE UPDATE OF task_id, run_id, client_key, objective, created_at ON run_ledger_tasks
BEGIN SELECT RAISE(ABORT, 'A Run ledger Task identity is immutable'); END;
CREATE TRIGGER run_ledger_task_dependencies_immutable
BEFORE UPDATE ON run_ledger_task_dependencies
BEGIN SELECT RAISE(ABORT, 'Run ledger dependencies are immutable'); END;

CREATE TRIGGER run_ledger_dispatches_admission
BEFORE INSERT ON run_ledger_dispatches
WHEN NEW.state <> 'active'
  OR NEW.ordinal <> 1 + (SELECT count(*) FROM run_ledger_dispatches
    WHERE task_id = NEW.task_id AND state = 'failed')
  OR EXISTS (SELECT 1 FROM run_ledger_dispatches
    WHERE task_id = NEW.task_id AND state <> 'failed')
  OR NOT EXISTS (
    SELECT 1 FROM session_turns t
    JOIN sessions s ON s.session_id = t.session_id
    JOIN run_ledgers r ON r.run_id = NEW.run_id
    WHERE t.turn_id = NEW.turn_id AND t.session_id = NEW.session_id
      AND s.workspace_id = r.workspace_id
  )
BEGIN SELECT RAISE(ABORT, 'Run ledger dispatch admission failed'); END;

CREATE TRIGGER run_ledger_dispatches_identity_immutable
BEFORE UPDATE OF dispatch_id, run_id, task_id, ordinal, session_id, turn_id, created_at
ON run_ledger_dispatches
BEGIN SELECT RAISE(ABORT, 'A Run ledger dispatch identity is immutable'); END;

CREATE TRIGGER run_ledger_dispatches_settle_once
BEFORE UPDATE OF state, settled_turn_id, evidence ON run_ledger_dispatches
WHEN OLD.state <> 'active' OR NEW.state = 'active'
  OR NOT EXISTS (
    SELECT 1 FROM session_turns settled
    JOIN session_turns dispatched ON dispatched.turn_id = OLD.turn_id
    WHERE settled.turn_id = NEW.settled_turn_id
      AND settled.session_id = OLD.session_id
      AND settled.sequence >= dispatched.sequence
  )
BEGIN SELECT RAISE(ABORT, 'A Run ledger dispatch settles once on its own Session'); END;

CREATE TRIGGER run_ledger_dispatches_no_delete BEFORE DELETE ON run_ledger_dispatches
BEGIN SELECT RAISE(ABORT, 'Run ledger dispatches are evidence'); END;
CREATE TRIGGER run_ledger_tasks_no_delete BEFORE DELETE ON run_ledger_tasks
BEGIN SELECT RAISE(ABORT, 'Run ledger Tasks are evidence'); END;
CREATE TRIGGER run_ledgers_no_delete BEFORE DELETE ON run_ledgers
BEGIN SELECT RAISE(ABORT, 'Run ledgers are evidence'); END;
`;
