export const migrationTwentySevenSql = `
ALTER TABLE voice_pi_relays
ADD COLUMN pi_session_id TEXT;

UPDATE voice_pi_relays
SET phase = 'outcome-unknown'
WHERE phase IN ('prepared', 'dispatching');

UPDATE voice_pi_relays
SET pi_session_id = 'maia_unavailable_runtime_session';

CREATE TABLE migration_twenty_seven_pi_session_guard (
  invalid INTEGER NOT NULL CHECK (invalid = 0)
) STRICT;

INSERT INTO migration_twenty_seven_pi_session_guard(invalid)
SELECT 1 FROM voice_pi_relays
WHERE pi_session_id IS NULL
  OR length(pi_session_id) NOT BETWEEN 1 AND 128
  OR pi_session_id GLOB '*[^A-Za-z0-9._:-]*'
LIMIT 1;

DROP TABLE migration_twenty_seven_pi_session_guard;

CREATE TRIGGER voice_pi_relays_require_pi_session_insert
BEFORE INSERT ON voice_pi_relays
WHEN NEW.pi_session_id IS NULL
  OR NEW.pi_session_id = 'maia_unavailable_runtime_session'
  OR length(NEW.pi_session_id) NOT BETWEEN 1 AND 128
  OR NEW.pi_session_id GLOB '*[^A-Za-z0-9._:-]*'
BEGIN
  SELECT RAISE(ABORT, 'voice Pi relay runtime Session identity is required');
END;

CREATE TRIGGER voice_pi_relays_require_pi_session_update
BEFORE UPDATE OF pi_session_id ON voice_pi_relays
WHEN NEW.pi_session_id IS NULL
  OR NEW.pi_session_id = 'maia_unavailable_runtime_session'
  OR length(NEW.pi_session_id) NOT BETWEEN 1 AND 128
  OR NEW.pi_session_id GLOB '*[^A-Za-z0-9._:-]*'
BEGIN
  SELECT RAISE(ABORT, 'voice Pi relay runtime Session identity is required');
END;
`;
