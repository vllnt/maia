import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";

import { policyLink } from "../policy/index.mjs";

/**
 * Rule id -> repository path (file, folder or folder prefix) -> occurrences.
 * @typedef {ReadonlyMap<string, ReadonlyMap<string, number>>} Occurrences
 */

/** The one tracked legacy baseline, shared with the lint-policy findings. */
export const baselinePath = "scripts/quality/lint-policy-baseline.json";
export const baselineSection = "sourceOrganization";

/** @param {unknown} value @returns {value is Readonly<Record<string, unknown>>} */
const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** @param {string} ruleId @param {unknown} entries @returns {ReadonlyMap<string, number>} */
const parseRuleEntries = (ruleId, entries) => {
  if (!isRecord(entries))
    throw new TypeError(`${baselinePath}: ${ruleId} must map paths to counts.`);
  return new Map(
    Object.entries(entries).map(([key, count]) => {
      if (
        typeof count !== "number" ||
        !Number.isSafeInteger(count) ||
        count < 1
      )
        throw new TypeError(
          `${baselinePath}: ${ruleId} ${key} needs a positive integer count.`,
        );
      return [key, count];
    }),
  );
};

/** @param {unknown} document @param {ReadonlySet<string>} ruleIds @returns {Occurrences} */
export const parseBaseline = (document, ruleIds) => {
  const section = isRecord(document) ? document[baselineSection] : undefined;
  if (!isRecord(section))
    throw new TypeError(
      `${baselinePath} must hold a ${baselineSection} object.`,
    );
  return new Map(
    Object.entries(section).map(([ruleId, entries]) => {
      if (!ruleIds.has(ruleId))
        throw new TypeError(`${baselinePath}: unknown rule ${ruleId}.`);
      return [ruleId, parseRuleEntries(ruleId, entries)];
    }),
  );
};

/** @param {string} file @param {ReadonlySet<string>} ruleIds */
export const readBaseline = (file, ruleIds) =>
  parseBaseline(
    /** @type {unknown} */ (JSON.parse(readFileSync(file, "utf8"))),
    ruleIds,
  );

/**
 * Reloads the baseline when the file changes, so a long-lived ESLint process
 * stays current. A missing or malformed file throws: lint fails closed.
 * @param {string} file @param {ReadonlySet<string>} ruleIds
 * @returns {() => Occurrences}
 */
export const makeBaselineReader = (file, ruleIds) => {
  /** @type {{ baseline: Occurrences; signature: string } | undefined} */
  let cache;
  return () => {
    const metadata = statSync(file);
    const signature = `${String(metadata.mtimeMs)}:${String(metadata.size)}`;
    if (cache?.signature !== signature)
      cache = { baseline: readBaseline(file, ruleIds), signature };
    return cache.baseline;
  };
};

/**
 * Content digest for ESLint's cache key, so a cached result expires with the
 * baseline that suppressed it. An unreadable file still fails at lint.
 * @param {string} file
 */
export const baselineDigest = (file) => {
  try {
    return createHash("sha256").update(readFileSync(file)).digest("hex");
  } catch {
    return "unreadable";
  }
};

/** @param {Occurrences} occurrences */
const entriesOf = (occurrences) =>
  [...occurrences].flatMap(([ruleId, entries]) =>
    [...entries].map(([key, count]) => ({ count, key, ruleId })),
  );

/** @param {string} ruleId @param {string} key @param {Readonly<{ allowed: number; count: number }>} counts */
const growthFinding = (ruleId, key, { allowed, count }) =>
  allowed === 0
    ? `${key}: new ${ruleId} violation; run ESLint on it and fix it, because the baseline only shrinks (${policyLink("baseline")})`
    : `${key}: ${ruleId} grew from ${String(allowed)} to ${String(count)} occurrences; fix the new ones, because the baseline only shrinks (${policyLink("baseline")})`;

/**
 * Ratchet comparison: growth fails, and so does a baseline entry above
 * its current count, until someone lowers or prunes that entry.
 * @param {Occurrences} current @param {Occurrences} baseline
 * @returns {ReadonlyArray<string>}
 */
export const compareWithBaseline = (current, baseline) => [
  ...entriesOf(current).flatMap(({ count, key, ruleId }) => {
    const allowed = baseline.get(ruleId)?.get(key) ?? 0;
    if (count > allowed)
      return [growthFinding(ruleId, key, { allowed, count })];
    return count < allowed
      ? [
          `${baselinePath}: lower ${ruleId} for ${key} from ${String(allowed)} to ${String(count)}`,
        ]
      : [];
  }),
  ...entriesOf(baseline)
    .filter(({ key, ruleId }) => !current.get(ruleId)?.has(key))
    .map(
      ({ key, ruleId }) =>
        `${baselinePath}: remove the resolved ${ruleId} entry for ${key}`,
    ),
];

/** Lowers or removes entries to match the tree; never adds or raises one. @param {Occurrences} current @param {Occurrences} baseline @returns {Occurrences} */
export const shrinkBaseline = (current, baseline) =>
  new Map(
    [...baseline]
      .map(([ruleId, entries]) => {
        const shrunk = [...entries].flatMap(([key, allowed]) => {
          const count = Math.min(allowed, current.get(ruleId)?.get(key) ?? 0);
          return count > 0 ? [/** @type {const} */ ([key, count])] : [];
        });
        return /** @type {const} */ ([ruleId, new Map(shrunk)]);
      })
      .filter(([, entries]) => entries.size > 0),
  );

/** Sorted plain object for the tracked JSON file. @param {Occurrences} occurrences */
export const serializeBaseline = (occurrences) =>
  Object.fromEntries(
    [...occurrences]
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([ruleId, entries]) => [
        ruleId,
        Object.fromEntries(
          [...entries].toSorted(([left], [right]) => left.localeCompare(right)),
        ),
      ]),
  );

/** @param {ReadonlyArray<{ count: number; label: string }>} entries */
const tally = (entries) =>
  [
    ...entries
      .reduce((totals, { count, label }) => {
        const total = totals.get(label) ?? { entries: 0, occurrences: 0 };
        totals.set(label, {
          entries: total.entries + 1,
          occurrences: total.occurrences + count,
        });
        return totals;
      }, /** @type {Map<string, { entries: number; occurrences: number }>} */ (new Map()))
      .entries(),
  ]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(
      ([label, total]) =>
        `  ${label}: ${String(total.entries)} entries, ${String(total.occurrences)} occurrences`,
    );

/** Human summary printed by check:quality. @param {Occurrences} baseline @returns {ReadonlyArray<string>} */
export const summarizeBaseline = (baseline) => {
  const entries = entriesOf(baseline);
  const occurrences = entries.reduce((total, { count }) => total + count, 0);
  return [
    `Source-organization legacy baseline: ${String(entries.length)} entries, ${String(occurrences)} occurrences; it only shrinks (${policyLink("baseline")}).`,
    "By rule:",
    ...tally(entries.map(({ count, ruleId }) => ({ count, label: ruleId }))),
    "By workspace:",
    ...tally(
      entries.map(({ count, key }) => ({
        count,
        label: key.split("/").slice(0, 2).join("/"),
      })),
    ),
  ];
};
