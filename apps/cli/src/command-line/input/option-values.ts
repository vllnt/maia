import { CliArgumentError } from "./arguments.js";

const MAX_SIGNED_INT_64 = 9_223_372_036_854_775_807n;
/** The protocol's default page size. */
const DEFAULT_PAGE_SIZE = 20;

/** A `--limit` from 1 to the top of the range (100 unless a list pages by more), or the default page. */
export const readPageSize = (
  value: string | undefined,
  maximum = 100,
): number => {
  if (value === undefined) return DEFAULT_PAGE_SIZE;
  const size = /^[1-9]\d{0,2}$/u.test(value) ? Number(value) : 0;
  if (size < 1 || size > maximum) {
    throw new CliArgumentError(
      `Option '--limit' must be an integer from 1 to ${String(maximum)}.`,
    );
  }
  return size;
};

const readInt64 = (value: string, errorMessage: string): string => {
  if (!/^(?:0|[1-9]\d*)$/u.test(value) || BigInt(value) > MAX_SIGNED_INT_64) {
    throw new CliArgumentError(errorMessage);
  }
  return value;
};

export const readCursor = (value = "0"): string =>
  readInt64(
    value,
    "Option '--after' must be a non-negative signed 64-bit integer cursor.",
  );

export const readRevisionOption = (
  value: string | undefined,
  option: `--${string}`,
): string => {
  if (value === undefined) {
    throw new CliArgumentError(`Option '${option}' is required.`);
  }
  return readInt64(
    value,
    `Option '${option}' must be a non-negative signed 64-bit integer.`,
  );
};

/**
 * Checks `--permission` with the caller's validator, which wraps the SDK schema
 * that `session create` and `import adopt` load. A value no vendor defines never
 * reaches the Node, and help and startup never load the SDK.
 */
export const readPermission = <TPermission extends string>(
  permission: string | undefined,
  validate: (permission: string) => TPermission | undefined,
): { readonly permission?: TPermission } => {
  if (permission === undefined) return {};
  const valid = validate(permission);
  if (valid === undefined)
    throw new CliArgumentError(
      "Option '--permission' must be a permission mode Claude Code or Codex defines.",
    );
  return { permission: valid };
};

export const readExpectedRevision = (value: string | undefined): string =>
  readRevisionOption(value, "--expected-revision");

/**
 * The revision to replace, when given. A retry with `--command-id` must name
 * the revision of its first attempt: a revision read again would be the one
 * that attempt wrote, and the Node would refuse the retry as other input.
 */
export const readOptionalRevision = (
  options: ReadonlyMap<string, string>,
): string | undefined => {
  const value = options.get("--expected-revision");
  if (value === undefined && options.has("--command-id"))
    throw new CliArgumentError(
      "Option '--command-id' needs '--expected-revision' with the revision of the first attempt.",
    );
  return value === undefined ? undefined : readExpectedRevision(value);
};

const DURATION = /^([1-9]\d{0,5})(s|m|h)$/u;
const unitSeconds = (unit: string | undefined): number => {
  if (unit === "h") return 3600;
  return unit === "m" ? 60 : 1;
};

const describeSeconds = (seconds: number): string => {
  if (seconds % 3600 === 0) return `${String(seconds / 3600)}h`;
  return seconds % 60 === 0
    ? `${String(seconds / 60)}m`
    : `${String(seconds)}s`;
};

/** A duration such as `30s`, `10m` or `1h`, in seconds within a range. */
export const readDuration = (
  value: string,
  option: `--${string}`,
  range: { readonly max: number; readonly min: number },
): number => {
  const match = DURATION.exec(value);
  const seconds = match === null ? 0 : Number(match[1]) * unitSeconds(match[2]);
  if (seconds < range.min || seconds > range.max)
    throw new CliArgumentError(
      `Option '${option}' must be a duration from ${describeSeconds(range.min)} to ${describeSeconds(range.max)}, such as 30s, 10m or 1h.`,
    );
  return seconds;
};

const DEFAULT_WAIT_SECONDS = 600;
const MAX_WAIT_SECONDS = 86_400;

/** `--timeout` of a wait: 10 minutes unless given, at most 24 hours. */
export const readWaitTimeoutSeconds = (value: string | undefined): number =>
  value === undefined
    ? DEFAULT_WAIT_SECONDS
    : readDuration(value, "--timeout", { max: MAX_WAIT_SECONDS, min: 1 });
