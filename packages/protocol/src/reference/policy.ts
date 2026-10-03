/** The resources a reference can name. */
export const REFERENCE_KINDS = [
  "connection",
  "container",
  "project",
  "session",
  "workspace",
] as const;

/** The kinds that have a default when a request names no reference. */
export const REFERENCE_DEFAULT_KINDS = ["project", "workspace"] as const;

/** The fewest hexadecimal digits an ID prefix needs. */
export const MIN_REFERENCE_PREFIX_LENGTH = 4;
/** The most candidates an ambiguous reference lists. */
export const MAX_REFERENCE_CANDIDATES = 8;
export const MAX_REFERENCE_LENGTH = 256;
export const MAX_REFERENCE_PATH_BYTES = 4096;
