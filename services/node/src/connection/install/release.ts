import { isNewer } from "../version/index.js";

/** How old a release must be before the Node installs it. */
export const MINIMUM_RELEASE_AGE_DAYS = 7;
const DAY_MS = 86_400_000;

/** A release without a prerelease or build part, such as `2.1.287`. */
const STABLE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;

export type Release = {
  readonly publishedAt: string;
  readonly version: string;
};

/**
 * The newest stable release the registry published at least 7 days before
 * `now`, and newer than `above` when the caller names one. The registry's `time`
 * map also holds `created` and `modified`; they are no versions and fail
 * the stable pattern.
 */
export const eligibleRelease = (
  times: Readonly<Record<string, string>>,
  now: Date,
  above?: string,
): Release | undefined => {
  const latest = now.getTime() - MINIMUM_RELEASE_AGE_DAYS * DAY_MS;
  const eligible = Object.entries(times)
    .filter(
      ([version, publishedAt]) =>
        STABLE.test(version) &&
        Date.parse(publishedAt) <= latest &&
        (above === undefined || isNewer(version, above)),
    )
    .map(([version, publishedAt]) => ({
      publishedAt: new Date(publishedAt).toISOString(),
      version,
    }));
  return eligible.length === 0
    ? undefined
    : eligible.reduce((best, release) =>
        isNewer(release.version, best.version) ? release : best,
      );
};
