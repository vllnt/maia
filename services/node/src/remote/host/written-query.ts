/**
 * Prints what the database in `process.argv[2]` holds past the one in
 * `process.argv[1]`, both opened without write access: `written=<count>` of
 * journal events with a newer sequence, then `type=<kind>:<count>` for the ten
 * most frequent kinds. A table the query cannot read fails the query.
 *
 * The restore script runs it on the pinned runtime after it stops the unit, so
 * no Node process runs and the events module cannot serve the read.
 */
export const WRITTEN_QUERY =
  'const { DatabaseSync } = require("node:sqlite"); const open = (path) => new DatabaseSync(path, { readOnly: true }); const after = open(process.argv[1]).prepare("SELECT coalesce(max(global_sequence), 0) AS n FROM domain_events").get().n; const kept = open(process.argv[2]); const total = kept.prepare("SELECT count(*) AS n FROM domain_events WHERE global_sequence > ?").get(after).n; const kinds = kept.prepare("SELECT event_type AS type, count(*) AS n FROM domain_events WHERE global_sequence > ? GROUP BY event_type ORDER BY n DESC, type LIMIT 10").all(after); process.stdout.write("written=" + total + "\\n" + kinds.map((kind) => "type=" + kind.type + ":" + kind.n + "\\n").join(""));';
