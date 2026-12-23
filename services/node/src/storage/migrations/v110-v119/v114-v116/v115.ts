/**
 * A routine's prompt, schedule and Agent change in place, and a routine moves
 * to another Project (ROUTINE-EDIT). v107 froze the whole definition; this
 * migration rebuilds that trigger around the columns no operation changes: the
 * identity, the name, the Connection route, the mode, who confirmed it and the
 * precheck. The table's checks still hold every row to one schedule kind and
 * one route. An update may now turn a schedule into an event one, so the
 * insert rule that keeps a precheck off an event routine gets its update twin.
 */
export const migrationOneHundredFifteenSql = `
DROP TRIGGER routines_definition_immutable;
CREATE TRIGGER routines_definition_immutable
BEFORE UPDATE OF routine_id, name, connection_id, executor, mode, model,
  confirmed_by, created_at, precheck_json
ON routines
BEGIN SELECT RAISE(ABORT, 'A routine definition is immutable'); END;
CREATE TRIGGER routines_precheck_time_only_update
BEFORE UPDATE OF event_kind ON routines
WHEN NEW.precheck_json IS NOT NULL AND NEW.event_kind IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'An event routine has no precheck'); END;
`;
