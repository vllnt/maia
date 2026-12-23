/**
 * A Session on a vendor account may name its model (D-471, D-472): the
 * vendor CLI takes it and decides whether it serves it. v86 held such a
 * binding to no model, so this rebuilds the binding trigger without that
 * rule. A vendor account still binds its own executor alone, and a gateway
 * any executor; the table's check still bounds a model's shape.
 */
export const migrationOneHundredNineteenSql = `
DROP TRIGGER session_executor_bindings_match_connection;
CREATE TRIGGER session_executor_bindings_match_connection
BEFORE INSERT ON session_executor_bindings
WHEN NOT (
  EXISTS (
    SELECT 1 FROM connection_gateways WHERE connection_id = NEW.connection_id
  )
  OR EXISTS (
    SELECT 1 FROM connections
    WHERE connection_id = NEW.connection_id AND executor = NEW.executor
  )
)
BEGIN SELECT RAISE(ABORT, 'Session executor binding does not match its connection'); END;
`;
