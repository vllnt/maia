import {
  MAX_TERMINAL_DURABLE_SCROLLBACK_BYTES_GLOBAL,
  MAX_TERMINAL_GENERATION,
  MAX_TERMINAL_OBSERVERS_GLOBAL,
  MAX_TERMINAL_OBSERVERS_PER_TERMINAL,
  MAX_TERMINAL_SCROLLBACK_BYTES,
  MAX_TERMINAL_SCROLLBACK_LINES,
} from "@maiaos/protocol";

const MAX_TERMINAL_DURABLE_EVENTS_PER_TERMINAL = 50_000;

/** The live chunks, events and observers a terminal keeps. */
export const observationSql = `
CREATE TABLE terminal_live_chunks (
  terminal_id TEXT NOT NULL,
  chunk_cursor INTEGER NOT NULL CHECK (chunk_cursor >= 1),
  generation INTEGER NOT NULL CHECK (
    generation BETWEEN 1 AND ${String(MAX_TERMINAL_GENERATION)}
  ),
  content BLOB NOT NULL,
  byte_length INTEGER NOT NULL CHECK (
    byte_length BETWEEN 1 AND 32768 AND length(content) = byte_length
  ),
  line_count INTEGER NOT NULL CHECK (
    line_count BETWEEN 0 AND byte_length
  ),
  content_digest TEXT NOT NULL CHECK (
    length(content_digest) = 64 AND content_digest NOT GLOB '*[^a-f0-9]*'
  ),
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (terminal_id, chunk_cursor),
  UNIQUE (terminal_id, chunk_cursor, generation),
  FOREIGN KEY (terminal_id, generation)
    REFERENCES terminal_live_generations(terminal_id, generation) ON DELETE RESTRICT
) STRICT, WITHOUT ROWID;

CREATE TRIGGER terminal_live_chunks_bound_insert
BEFORE INSERT ON terminal_live_chunks
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM terminal_live_sessions
    WHERE terminal_id = NEW.terminal_id
      AND generation = NEW.generation
      AND chunk_head + 1 = NEW.chunk_cursor
      AND deleted_at IS NULL
      AND state IN ('running', 'closing', 'restarting')
  ) THEN RAISE(ABORT, 'terminal_live_chunk_sequence_invalid') END;
  SELECT CASE WHEN (
    SELECT COUNT(*) FROM terminal_live_chunks
    WHERE terminal_id = NEW.terminal_id
  ) >= ${String(MAX_TERMINAL_DURABLE_EVENTS_PER_TERMINAL)}
  THEN RAISE(ABORT, 'terminal_live_chunk_history_limit') END;
  SELECT CASE WHEN (
    SELECT retained_bytes + NEW.byte_length FROM terminal_live_sessions
    WHERE terminal_id = NEW.terminal_id
  ) > ${String(MAX_TERMINAL_SCROLLBACK_BYTES)}
  THEN RAISE(ABORT, 'terminal_live_scrollback_bytes_limit') END;
  SELECT CASE WHEN (
    SELECT retained_lines + NEW.line_count FROM terminal_live_sessions
    WHERE terminal_id = NEW.terminal_id
  ) > ${String(MAX_TERMINAL_SCROLLBACK_LINES)}
  THEN RAISE(ABORT, 'terminal_live_scrollback_lines_limit') END;
  SELECT CASE WHEN (
    SELECT COALESCE(SUM(retained_bytes), 0) FROM terminal_live_sessions
  ) + NEW.byte_length > ${String(MAX_TERMINAL_DURABLE_SCROLLBACK_BYTES_GLOBAL)}
  THEN RAISE(ABORT, 'terminal_live_global_scrollback_limit') END;
END;

CREATE TRIGGER terminal_live_chunks_immutable
BEFORE UPDATE ON terminal_live_chunks
BEGIN
  SELECT RAISE(ABORT, 'terminal_live_chunk_immutable');
END;

CREATE TRIGGER terminal_live_chunks_account_insert
AFTER INSERT ON terminal_live_chunks
BEGIN
  UPDATE terminal_live_sessions
  SET retained_bytes = retained_bytes + NEW.byte_length,
    retained_lines = retained_lines + NEW.line_count,
    chunk_head = NEW.chunk_cursor
  WHERE terminal_id = NEW.terminal_id;
END;

CREATE TRIGGER terminal_live_chunks_account_delete
AFTER DELETE ON terminal_live_chunks
BEGIN
  UPDATE terminal_live_sessions
  SET retained_bytes = retained_bytes - OLD.byte_length,
    retained_lines = retained_lines - OLD.line_count
  WHERE terminal_id = OLD.terminal_id;
END;

CREATE TABLE terminal_live_events (
  terminal_id TEXT NOT NULL,
  event_cursor INTEGER NOT NULL CHECK (event_cursor >= 1),
  generation INTEGER NOT NULL CHECK (
    generation BETWEEN 1 AND ${String(MAX_TERMINAL_GENERATION)}
  ),
  event_type TEXT NOT NULL CHECK (
    event_type IN (
      'output', 'cleanup', 'exit', 'gap', 'controller-revoked',
      'lifecycle-transition'
    )
  ),
  chunk_cursor INTEGER,
  metadata_json TEXT NOT NULL CHECK (
    json_valid(metadata_json) AND length(CAST(metadata_json AS BLOB)) <= 65536
      AND instr(metadata_json, 'bytesBase64') = 0
  ),
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (terminal_id, event_cursor),
  CHECK (
    (event_type = 'output' AND chunk_cursor IS NOT NULL) OR
    (event_type <> 'output' AND chunk_cursor IS NULL)
  ),
  FOREIGN KEY (terminal_id, generation)
    REFERENCES terminal_live_generations(terminal_id, generation) ON DELETE RESTRICT,
  FOREIGN KEY (terminal_id, chunk_cursor, generation)
    REFERENCES terminal_live_chunks(terminal_id, chunk_cursor, generation) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;

CREATE TRIGGER terminal_live_events_bound_insert
BEFORE INSERT ON terminal_live_events
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM terminal_live_sessions
    WHERE terminal_id = NEW.terminal_id
      AND generation = NEW.generation
      AND event_head + 1 = NEW.event_cursor
      AND deleted_at IS NULL
  ) THEN RAISE(ABORT, 'terminal_live_event_sequence_invalid') END;
  SELECT CASE WHEN (
    SELECT COUNT(*) FROM terminal_live_events
    WHERE terminal_id = NEW.terminal_id
  ) >= ${String(MAX_TERMINAL_DURABLE_EVENTS_PER_TERMINAL)}
  THEN RAISE(ABORT, 'terminal_live_event_history_limit') END;
END;

CREATE TRIGGER terminal_live_events_advance_head
AFTER INSERT ON terminal_live_events
BEGIN
  UPDATE terminal_live_sessions
  SET event_head = NEW.event_cursor
  WHERE terminal_id = NEW.terminal_id;
END;

CREATE TRIGGER terminal_live_events_immutable
BEFORE UPDATE ON terminal_live_events
BEGIN
  SELECT RAISE(ABORT, 'terminal_live_event_immutable');
END;

CREATE TABLE terminal_live_observers (
  observer_id TEXT PRIMARY KEY NOT NULL,
  terminal_id TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK (
    generation BETWEEN 1 AND ${String(MAX_TERMINAL_GENERATION)}
  ),
  attach_id TEXT NOT NULL,
  command_id TEXT UNIQUE NOT NULL,
  after_cursor INTEGER NOT NULL CHECK (after_cursor >= 0),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (terminal_id, attach_id),
  FOREIGN KEY (terminal_id, generation)
    REFERENCES terminal_live_generations(terminal_id, generation) ON DELETE RESTRICT
) STRICT;

CREATE TRIGGER terminal_live_observers_bound_insert
BEFORE INSERT ON terminal_live_observers
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM terminal_live_sessions
    WHERE terminal_id = NEW.terminal_id AND generation = NEW.generation
      AND deleted_at IS NULL
      AND state IN ('creating', 'running', 'closing', 'restarting')
  ) THEN RAISE(ABORT, 'terminal_live_observer_generation_stale') END;
  SELECT CASE WHEN (
    SELECT COUNT(*) FROM terminal_live_observers
  ) >= ${String(MAX_TERMINAL_OBSERVERS_GLOBAL)}
  THEN RAISE(ABORT, 'terminal_live_observer_global_limit') END;
  SELECT CASE WHEN (
    SELECT COUNT(*) FROM terminal_live_observers
    WHERE terminal_id = NEW.terminal_id
  ) >= ${String(MAX_TERMINAL_OBSERVERS_PER_TERMINAL)}
  THEN RAISE(ABORT, 'terminal_live_observer_terminal_limit') END;
END;

CREATE TRIGGER terminal_live_observers_bound_update
BEFORE UPDATE ON terminal_live_observers
BEGIN
  SELECT CASE WHEN NEW.observer_id <> OLD.observer_id
    OR NEW.terminal_id <> OLD.terminal_id OR NEW.generation <> OLD.generation
    OR NEW.attach_id <> OLD.attach_id OR NEW.command_id <> OLD.command_id
    OR NEW.created_at <> OLD.created_at
  THEN RAISE(ABORT, 'terminal_live_observer_identity_immutable') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM terminal_live_sessions
    WHERE terminal_id = NEW.terminal_id AND generation = NEW.generation
      AND deleted_at IS NULL
      AND state IN ('creating', 'running', 'closing', 'restarting')
  ) THEN RAISE(ABORT, 'terminal_live_observer_generation_stale') END;
END;
`;
