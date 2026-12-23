import {
  MAX_TERMINAL_CONTROLLER_REQUESTS_GLOBAL,
  MAX_TERMINAL_CONTROLLER_REQUESTS_PER_TERMINAL,
  MAX_TERMINAL_GENERATION,
} from "@maiaos/protocol";

/** The controller requests and leases. */
export const controllerSql = `
CREATE TABLE terminal_live_controller_requests (
  controller_request_id TEXT PRIMARY KEY NOT NULL,
  terminal_id TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK (
    generation BETWEEN 1 AND ${String(MAX_TERMINAL_GENERATION)}
  ),
  command_id TEXT UNIQUE NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'ready', 'denied')),
  position INTEGER,
  requested_lease_ms INTEGER NOT NULL CHECK (
    requested_lease_ms BETWEEN 1000 AND 30000
  ),
  denial_reason TEXT CHECK (
    denial_reason IS NULL OR denial_reason IN ('expired', 'policy', 'queue_saturated')
  ),
  requested_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (terminal_id, generation, position),
  CHECK (
    (state = 'pending' AND position BETWEEN 1 AND ${String(MAX_TERMINAL_CONTROLLER_REQUESTS_PER_TERMINAL)}
      AND denial_reason IS NULL) OR
    (state = 'ready' AND position IS NULL AND denial_reason IS NULL) OR
    (state = 'denied' AND position IS NULL AND denial_reason IS NOT NULL)
  ),
  FOREIGN KEY (terminal_id, generation)
    REFERENCES terminal_live_generations(terminal_id, generation) ON DELETE RESTRICT
) STRICT;

CREATE TRIGGER terminal_live_controller_requests_bound_insert
BEFORE INSERT ON terminal_live_controller_requests
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM terminal_live_sessions
    WHERE terminal_id = NEW.terminal_id AND generation = NEW.generation
      AND state = 'running' AND deleted_at IS NULL
  ) THEN RAISE(ABORT, 'terminal_live_controller_generation_stale') END;
  SELECT CASE WHEN (
    SELECT COUNT(*) FROM terminal_live_controller_requests
    WHERE state IN ('pending', 'ready')
  ) >= ${String(MAX_TERMINAL_CONTROLLER_REQUESTS_GLOBAL)}
  THEN RAISE(ABORT, 'terminal_live_controller_request_global_limit') END;
  SELECT CASE WHEN (
    SELECT COUNT(*) FROM terminal_live_controller_requests
    WHERE terminal_id = NEW.terminal_id AND state IN ('pending', 'ready')
  ) >= ${String(MAX_TERMINAL_CONTROLLER_REQUESTS_PER_TERMINAL)}
  THEN RAISE(ABORT, 'terminal_live_controller_request_terminal_limit') END;
END;

CREATE TRIGGER terminal_live_controller_requests_bound_update
BEFORE UPDATE ON terminal_live_controller_requests
BEGIN
  SELECT CASE WHEN NEW.controller_request_id <> OLD.controller_request_id
    OR NEW.terminal_id <> OLD.terminal_id OR NEW.generation <> OLD.generation
    OR NEW.command_id <> OLD.command_id
    OR NEW.requested_lease_ms <> OLD.requested_lease_ms
    OR NEW.requested_at <> OLD.requested_at
  THEN RAISE(ABORT, 'terminal_live_controller_request_identity_immutable') END;
  SELECT CASE WHEN NOT (
    (OLD.state = 'pending' AND NEW.state = 'pending'
      AND NEW.denial_reason IS NULL) OR
    (OLD.state = 'pending' AND NEW.state IN ('ready', 'denied')) OR
    (OLD.state = 'ready' AND NEW.state = 'denied')
  ) THEN RAISE(ABORT, 'terminal_live_controller_request_final') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM terminal_live_sessions
    WHERE terminal_id = NEW.terminal_id AND generation = NEW.generation
      AND deleted_at IS NULL
      AND state IN ('running', 'closing', 'restarting')
  ) THEN RAISE(ABORT, 'terminal_live_controller_generation_stale') END;
END;

CREATE TABLE terminal_live_controller_leases (
  lease_id TEXT PRIMARY KEY NOT NULL,
  terminal_id TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK (
    generation BETWEEN 1 AND ${String(MAX_TERMINAL_GENERATION)}
  ),
  epoch INTEGER NOT NULL CHECK (epoch >= 1),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  state TEXT NOT NULL CHECK (state IN ('active', 'expired', 'released', 'revoked')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (terminal_id, generation, epoch),
  FOREIGN KEY (terminal_id, generation)
    REFERENCES terminal_live_generations(terminal_id, generation) ON DELETE RESTRICT
) STRICT;

CREATE UNIQUE INDEX terminal_live_controller_one_active
ON terminal_live_controller_leases(terminal_id) WHERE state = 'active';

CREATE TRIGGER terminal_live_controller_leases_bound_insert
BEFORE INSERT ON terminal_live_controller_leases
BEGIN
  SELECT CASE WHEN NEW.state <> 'active' OR NOT EXISTS (
    SELECT 1 FROM terminal_live_sessions
    WHERE terminal_id = NEW.terminal_id AND generation = NEW.generation
      AND state = 'running' AND deleted_at IS NULL
  ) THEN RAISE(ABORT, 'terminal_live_controller_lease_invalid') END;
END;

CREATE TRIGGER terminal_live_controller_leases_reactivate_guard
BEFORE UPDATE ON terminal_live_controller_leases
BEGIN
  SELECT CASE WHEN NEW.lease_id <> OLD.lease_id
    OR NEW.terminal_id <> OLD.terminal_id OR NEW.generation <> OLD.generation
    OR NEW.epoch <> OLD.epoch OR NEW.created_at <> OLD.created_at
  THEN RAISE(ABORT, 'terminal_live_controller_lease_identity_immutable') END;
  SELECT CASE WHEN OLD.state <> 'active'
    OR NEW.state NOT IN ('active', 'expired', 'released', 'revoked')
    OR NEW.revision <> OLD.revision + 1
  THEN RAISE(ABORT, 'terminal_live_controller_lease_final') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM terminal_live_sessions
    WHERE terminal_id = NEW.terminal_id AND generation = NEW.generation
      AND state IN ('running', 'closing', 'restarting') AND deleted_at IS NULL
  ) THEN RAISE(ABORT, 'terminal_live_controller_lease_generation_stale') END;
END;
`;
