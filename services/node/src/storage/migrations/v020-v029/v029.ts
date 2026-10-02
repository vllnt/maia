export const migrationTwentyNineSql = `
CREATE TRIGGER sessions_fixed_pi_insert
BEFORE INSERT ON sessions
WHEN NEW.runtime <> 'pi' OR NEW.profile <> 'pi-rpc'
BEGIN
  SELECT RAISE(ABORT, 'new Sessions require fixed Pi identity');
END;

CREATE TRIGGER sessions_runtime_profile_immutable
BEFORE UPDATE OF runtime, profile ON sessions
WHEN NEW.runtime <> OLD.runtime OR NEW.profile <> OLD.profile
BEGIN
  SELECT RAISE(ABORT, 'Session runtime identity is immutable');
END;

CREATE TRIGGER session_runtime_activations_fixed_pi_insert
BEFORE INSERT ON session_runtime_activations
WHEN NEW.runtime <> 'pi' OR NEW.profile <> 'pi-rpc'
BEGIN
  SELECT RAISE(ABORT, 'new Session activations require fixed Pi identity');
END;

CREATE TRIGGER session_runtime_activations_runtime_profile_immutable
BEFORE UPDATE OF runtime, profile ON session_runtime_activations
WHEN NEW.runtime <> OLD.runtime OR NEW.profile <> OLD.profile
BEGIN
  SELECT RAISE(ABORT, 'Session activation runtime identity is immutable');
END;
`;
