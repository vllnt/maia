/**
 * The whole SemVer 2.0.0 grammar: no leading zeros in a number or a numeric
 * prerelease identifier, no empty identifier, nothing after the build. Build
 * metadata carries no precedence, so the pattern skips it.
 */
const VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
const NUMERIC = /^\d+$/u;

const parsed = (version: string) => {
  const match = VERSION.exec(version);
  return match === null
    ? undefined
    : {
        core: match.slice(1, 4),
        prerelease: match[4]?.split(".") ?? [],
      };
};

/** 1 when `left` ranks higher, -1 when lower, 0 when equal. */
const order = (left: number | string, right: number | string): number =>
  Number(left > right) - Number(left < right);

/** Validated digits carry no leading zero, so more digits mean a bigger number; equal lengths compare as text. */
const compareDigits = (left: string, right: string): number =>
  order(left.length, right.length) || order(left, right);

/** Numbers rank by value and below text; text ranks by character. */
const compareIdentifier = (left: string, right: string): number => {
  const leftNumeric = NUMERIC.test(left);
  const rightNumeric = NUMERIC.test(right);
  if (leftNumeric && rightNumeric) return compareDigits(left, right);
  return leftNumeric === rightNumeric
    ? order(left, right)
    : order(Number(rightNumeric), Number(leftNumeric));
};

/** A release outranks its prereleases; a longer list outranks its own prefix. */
const comparePrerelease = (
  left: readonly string[],
  right: readonly string[],
): number => {
  const release = order(Number(left.length === 0), Number(right.length === 0));
  if (release !== 0 || left.length === 0) return release;
  const differing = left
    .map((identifier, index) =>
      right[index] === undefined
        ? 1
        : compareIdentifier(identifier, right[index]),
    )
    .find((result) => result !== 0);
  return differing ?? order(left.length, right.length);
};

/** Whether `version` is a whole SemVer 2.0.0 version. */
export const isVersion = (version: string): boolean =>
  parsed(version) !== undefined;

const LONG_DIGIT_RUN = /\d{6}/u;
const IDENTIFIER_SEPARATOR = /[.+-]/u;
const MAX_IDENTIFIER_LENGTH = 16;

/**
 * Whether `version` is a whole SemVer 2.0.0 version that is safe to store and
 * show: no run of more than five digits anywhere, and no part between dots,
 * hyphens or the build sign longer than 16 characters. A vendor's version
 * reaches failures, stored runs and events, so it never carries a long run of
 * vendor digits or a token-shaped identifier.
 *
 * @example isBoundedVersion("0.153.1-beta.1") // true
 * @example isBoundedVersion("0.153.0+834729105638") // false
 */
export const isBoundedVersion = (version: string): boolean =>
  isVersion(version) &&
  !LONG_DIGIT_RUN.test(version) &&
  version
    .split(IDENTIFIER_SEPARATOR)
    .every((part) => part.length <= MAX_IDENTIFIER_LENGTH);

/**
 * 1 when `left` outranks `right` by semantic version precedence, -1 when it
 * ranks lower, 0 when they rank equal (build metadata aside); undefined when
 * either is not a whole SemVer 2.0.0 version.
 */
export const compareVersions = (
  left: string,
  right: string,
): number | undefined => {
  const next = parsed(left);
  const current = parsed(right);
  if (next === undefined || current === undefined) return undefined;
  const core = next.core
    .map((part, index) => compareDigits(part, current.core[index] ?? "0"))
    .find((result) => result !== 0);
  return core ?? comparePrerelease(next.prerelease, current.prerelease);
};

/** Whether `candidate` outranks `installed` by semantic version precedence; an unreadable version is never newer. */
export const isNewer = (candidate: string, installed: string): boolean =>
  (compareVersions(candidate, installed) ?? 0) > 0;
