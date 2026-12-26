import { stripVTControlCharacters } from "node:util";

/**
 * Splits the test files of a package into shards of near-equal run time (the
 * rules and the refresh are in docs/contributing/testing.mdx#test-shards). A
 * path from the package, as Vitest prints it, names each file.
 */

/**
 * The seconds a file with no listed weight takes. The files under the listing
 * threshold averaged 0.33 s of test time in the measured run and a file also
 * costs time to load, so a constant a little above that keeps the file counts
 * even without a weight for every file.
 */
export const defaultWeight = 0.5;

/** Code-unit order, so no locale changes a result. @param {string} a @param {string} b */
const byPath = (a, b) => Number(a > b) - Number(a < b);

/**
 * `count` lists that together hold each file once: the heaviest file first,
 * into the shard with the least load, the lowest index on a tie. The result
 * depends on the set of files and the weights alone, never on their order, so
 * every shard job computes the same split. A weight for a file outside the
 * list does nothing; a file with no weight takes `defaultWeight`.
 * @param {ReadonlyArray<string>} files
 * @param {Readonly<Record<string, number>>} weights seconds by path
 * @param {number} count
 * @returns {Array<Array<string>>}
 */
export const assignShards = (files, weights, count) => {
  const seconds = new Map(
    files.map((file) => [
      file,
      Object.hasOwn(weights, file) ? weights[file] : defaultWeight,
    ]),
  );
  const refused = [...seconds].find(
    ([, weight]) =>
      typeof weight !== "number" || !Number.isFinite(weight) || weight < 0,
  );
  if (refused !== undefined) {
    throw new TypeError(`The weight of ${refused[0]} must be 0 s or more.`);
  }
  /** @param {string} file */
  const weightOf = (file) => seconds.get(file) ?? defaultWeight;
  const shards = Array.from({ length: count }, () => ({
    files: /** @type {Array<string>} */ ([]),
    load: 0,
  }));
  [...seconds.keys()]
    .sort((a, b) => weightOf(b) - weightOf(a) || byPath(a, b))
    .forEach((file) => {
      const lightest = shards.reduce((least, shard) =>
        shard.load < least.load ? shard : least,
      );
      lightest.files.push(file);
      lightest.load += weightOf(file);
    });
  return shards.map(({ files: assigned }) => assigned.sort(byPath));
};

/** `✓ src/a.test.ts (3 tests) 1234ms`, after any prefix, as the default reporter prints it, without its colour codes. */
const reportLine = /(\S+\.(?:spec|test)\.[cm]?[jt]sx?) \([^)]*\) (\d+)ms$/u;

/**
 * The file and its seconds from each reporter line of one saved log.
 * @param {string} report
 * @returns {Array<[string, number]>}
 */
const fileTimes = (report) =>
  stripVTControlCharacters(report)
    .split(/\r?\n/u)
    .flatMap((line) => {
      const [, file, milliseconds] = reportLine.exec(line.trimEnd()) ?? [];
      return file === undefined || milliseconds === undefined
        ? []
        : [
            /** @type {[string, number]} */ ([
              file,
              Number(milliseconds) / 1000,
            ]),
          ];
    });

/**
 * The weights to commit from saved reporter output: the files that take more
 * than `threshold` seconds on average (a faster file takes the default), in
 * seconds to one decimal, sorted by path.
 * @param {ReadonlyArray<string>} reports
 * @param {number} [threshold]
 * @returns {Record<string, number>}
 */
export const slowFileWeights = (reports, threshold = 2) => {
  /** @type {Map<string, Array<number>>} */
  const runs = new Map();
  reports.flatMap(fileTimes).forEach(([file, seconds]) => {
    runs.set(file, [...(runs.get(file) ?? []), seconds]);
  });
  return Object.fromEntries(
    [...runs]
      .map(([file, times]) => ({
        file,
        mean: times.reduce((sum, time) => sum + time, 0) / times.length,
      }))
      .filter(({ mean }) => mean > threshold)
      .sort((a, b) => byPath(a.file, b.file))
      .map(({ file, mean }) => [file, Math.round(mean * 10) / 10]),
  );
};

/** The middle value, or 1 for none. @param {ReadonlyArray<number>} values */
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = (sorted.length - 1) / 2;
  return sorted.length === 0
    ? 1
    : ((sorted[Math.floor(middle)] ?? 1) + (sorted[Math.ceil(middle)] ?? 1)) /
        2;
};

/**
 * The file time each shard's saved log holds, at the speed of the runner the
 * weights come from, and whether one shard holds more than `limit` seconds
 * over another: the trigger to refresh the weights. A runner moves every
 * file of its shard by the same factor, about 20% either way, so each log's
 * time counts divided by the median of its listed files' time over their
 * weight; what remains is what the weights miss: a new, grown or deleted
 * file. Pass the weights the run split its files by.
 * @param {ReadonlyArray<string>} reports one log per shard of one run
 * @param {Readonly<Record<string, number>>} weights seconds by path
 * @param {number} [limit]
 * @returns {{ sums: Array<number>, unbalanced: boolean }}
 */
export const fileTimeSums = (reports, weights, limit = 60) => {
  const sums = reports.map((report) => {
    const times = fileTimes(report);
    const speed = median(
      times.flatMap(([file, seconds]) => {
        const weight = Object.hasOwn(weights, file) ? weights[file] : 0;
        return weight !== undefined && weight > 0 ? [seconds / weight] : [];
      }),
    );
    const total = times.reduce((sum, [, seconds]) => sum + seconds, 0);
    return Math.round((total / speed) * 10) / 10;
  });
  return { sums, unbalanced: Math.max(...sums) - Math.min(...sums) > limit };
};
