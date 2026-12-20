const KINDS = "connection|container|project|session|workspace";

/**
 * A usage placeholder naming a resource of one kind: `<session-id>`,
 * `<recipient-session-id>`, `<connection>`. The kind is the first group.
 */
export const REFERENCE_PLACEHOLDER = new RegExp(
  `^<(?:[a-z]+-)*?(${KINDS})(?:-id)?>$`,
  "u",
);

/** A usage that names at least one such placeholder; the dispatcher checks it before loading the resolver. */
export const REFERENCE_USAGE = new RegExp(
  `<(?:[a-z]+-)*?(?:${KINDS})(?:-id)?>`,
  "u",
);

/**
 * A leaf's route: the argument whose exact ID selects the one Node that
 * holds it (D-175), `<routine-id>`, `<session-id|codex:<id>>` or a scope
 * option such as `--project`. The kind is the first group.
 */
export const ROUTE_ARGUMENT =
  /^(?:--|<(?:[a-z]+-)*?)(approval|command|inbox|project|routine|session|terminal|turn|workspace)(?:-id(?:\|.+)?>)?$/u;

/** A route argument, or alternatives such as `--project` and `--workspace`, of which a command gives one. */
export type LeafRoute = readonly [string, string] | string;
