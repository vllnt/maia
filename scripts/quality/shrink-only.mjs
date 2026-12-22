import console from "node:console";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";

import { runGit } from "./change-scope.mjs";
import { isCalendarDate } from "./dependency-graph.mjs";
import { comparisonBase } from "./known-test-failures.mjs";

/**
 * Baselines never grow (docs/contributing/development.mdx#baselines-never-grow).
 * The tree checks hold the code to each legacy baseline; this check holds
 * each baseline file to its own version at the merge base, so a change
 * cannot add a violation and raise the baseline to match. Every entry
 * counts: a count, a list item, an object's key. An entry the base lacks,
 * or a count above the base's, fails. A file the base lacks is new and
 * passes. An entry on a file git sees as renamed since the base counts at
 * the file's new path, so a move carries its entries and adds none. Until
 * a document's `splitsCarryBaselineUntil` date, a pure split's parts count
 * as their original (`splitsOf`). The
 * known test failures and the instruction budgets have their
 * own base checks and are not listed here.
 */

/**
 * A covered baseline. `reseed` names a tool's pinned version and the
 * sections that tool measures: when the pin differs from the merge base's,
 * an upgrade re-seeded those sections and the check skips them. The pin
 * lives outside the baseline, so an edit to the baseline alone never
 * skips anything. `formerPin` is where the pin lived before a move: when the
 * base has no file at `pin`, the check reads the base's version there, so a
 * move alone is no upgrade. A version that either side lacks is no upgrade either, so a
 * missing pin re-seeds nothing.
 * @typedef {Readonly<{ dependency: string; formerPin?: string; pin: string; sections: ReadonlyArray<string> }>} Reseed
 *
 * `rules` names the sections keyed by lint rule and the directory that
 * defines the rules. A rule is new when the merge base neither lists it in
 * its section nor names it in that directory; its first counts seed the
 * baseline, and from the next change on they hold like any other rule's.
 * A rule the base defines with no entries, because its code was clean,
 * is not new, so its first entry still fails.
 * @typedef {Readonly<{ sections: ReadonlyArray<string>; sources: string }>} RuleLedger
 *
 * `opens` names a top-level section that grows while the base document's
 * `until` date is today or later (UTC); its entries are
 * `<section> › <key> › <value>`, so a changed value is a new entry.
 * @typedef {Readonly<{ section: string; until: string }>} Opening
 * @typedef {Readonly<{ opens?: Opening; path: string; reseed?: Reseed; rules?: RuleLedger }>} Baseline
 */

/** @type {ReadonlyArray<Baseline>} */
export const baselines = [
  {
    path: "scripts/quality/lint-policy-baseline.json",
    rules: {
      sections: ["effectBoundaries", "sourceOrganization", "testQuality"],
      sources: "scripts/eslint",
    },
  },
  {
    // Split parts may join a recorded cycle until the size sprint ends.
    opens: { section: "splitParts", until: "pureSplitsJoinCyclesUntil" },
    path: "scripts/quality/dependency-graph-baseline.json",
  },
  { path: "scripts/quality/reachable-files-baseline.json" },
  // The tests CI leaves out of the web E2E job (apps/web/playwright.config.ts).
  { path: "apps/web/playwright.ci-exclusions.json" },
  { path: "scripts/quality/type-escapes-baseline.json" },
  {
    path: "scripts/quality/native-gate-baselines.json",
    // `native-gate --write` re-seeds the counts after a scriptc upgrade;
    // the accepted blockers stay a reviewed list.
    reseed: {
      dependency: "scriptc",
      formerPin: "tools/native/package.json",
      pin: "scripts/quality/native/package.json",
      sections: ["packages", "programs"],
    },
  },
];

/**
 * The field that dates a document's pure-split allowance: a baseline that
 * holds it lets a pure split carry entries until that day (UTC,
 * inclusive). The field holds a date, not an entry.
 */
const splitDate = "splitsCarryBaselineUntil";

/**
 * Fields that describe a file or a program rather than list what it
 * excuses: a schema version, an entry file, the tool version and the dates
 * the pure-split allowances end (dates, not entries).
 */
const ignored = new Set([
  "entry",
  "pureSplitsJoinCyclesUntil",
  "schemaVersion",
  "scriptc",
  splitDate,
]);

/** @param {string} place @param {string} part */
const under = (place, part) => (place === "" ? part : `${place} › ${part}`);

/**
 * Every entry of a baseline document and its count. A number counts as
 * itself; a string counts once, under its place in a list or, as an
 * object's value (a reason), as that object's key; in a `valued` section
 * the value is data and joins the entry. A list item has no index, so a
 * reordered or split list keeps its entries.
 * @param {unknown} value @param {string} [place]
 * @param {ReadonlySet<string>} [valued]
 * @returns {ReadonlyArray<readonly [string, number]>}
 */
const flatten = (value, place = "", valued = new Set()) => {
  if (typeof value === "number") return [[place, value]];
  if (typeof value === "string") return [[under(place, value), 1]];
  if (Array.isArray(value))
    return value.flatMap((item) => flatten(item, place, valued));
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value)
    .filter(([key]) => !ignored.has(key))
    .flatMap(([key, item]) =>
      typeof item === "string"
        ? [
            /** @type {const} */ ([
              valued.has(place)
                ? under(under(place, key), item)
                : under(place, key),
              1,
            ]),
          ]
        : flatten(item, under(place, key), valued),
    );
};

/**
 * Every entry of a baseline document and its count; the `valued`
 * top-level sections count each string value as part of its entry.
 * @param {unknown} document @param {ReadonlySet<string>} [valued]
 * @returns {ReadonlyMap<string, number>}
 */
export const entriesOf = (document, valued) =>
  flatten(document, "", valued).reduce(
    (entries, [key, count]) =>
      entries.set(key, (entries.get(key) ?? 0) + count),
    /** @type {Map<string, number>} */ (new Map()),
  );

/**
 * An entry with each renamed file's old path in it replaced by the new
 * one. A path counts as a whole word of a part: `a.ts`, `static a.ts` or
 * `a.ts: a message`, never a longer path that starts with it.
 * @param {string} entry @param {ReadonlyMap<string, string>} renames
 */
const moved = (entry, renames) =>
  entry
    .split(" › ")
    .map((part) =>
      part
        .split(" ")
        .map((word) => {
          const path = word.endsWith(":") ? word.slice(0, -1) : word;
          const to = renames.get(path);
          return to === undefined ? word : word.replace(path, () => to);
        })
        .join(" "),
    )
    .join(" › ");

/**
 * Each entry of the base with a renamed file's entries at its new path.
 * @param {ReadonlyMap<string, number>} entries
 * @param {ReadonlyMap<string, string>} renames
 * @returns {ReadonlyMap<string, number>}
 */
const movedEntries = (entries, renames) =>
  [...entries].reduce((moves, [key, count]) => {
    const at = moved(key, renames);
    return moves.set(at, (moves.get(at) ?? 0) + count);
  }, /** @type {Map<string, number>} */ (new Map()));

/** The sections whose string values are data. @param {Baseline} baseline */
const valuedOf = ({ opens }) =>
  new Set(opens === undefined ? [] : [opens.section]);

/** The fix every growth message names. */
const fix =
  "fix the code instead; a baseline never grows (docs/contributing/development.mdx#baselines-never-grow)";

/**
 * The file paths an entry names: words whose last segment has an
 * extension, such as `a/b.ts` or `a/b.ts:`.
 * @param {string} entry @returns {ReadonlyArray<string>}
 */
const pathsIn = (entry) =>
  entry
    .split(" › ")
    .flatMap((part) => part.split(" "))
    .map((word) => (word.endsWith(":") ? word.slice(0, -1) : word))
    .filter((word) => /^[^.].*\.[A-Za-z0-9]+$/u.test(posix.basename(word)));

/** @param {ReadonlyMap<string, number>} entries @param {string} path */
const countOn = (entries, path) =>
  [...entries].reduce(
    (sum, [entry, count]) =>
      pathsIn(entry).includes(path) ? sum + count : sum,
    0,
  );

/**
 * Whether `part` sits where a split of `original` puts its code: under its
 * stem folder (`a/b.ts` → `a/b/`, the name up to its first dot) or beside
 * it in the same folder. Baseline paths are POSIX paths on every host.
 * @param {string} original @param {string} part
 */
const placesPart = (original, part) => {
  const folder = posix.dirname(original);
  const stem = posix.basename(original).split(".")[0] ?? "";
  return (
    posix.dirname(part) === folder ||
    part.startsWith(`${posix.join(folder, stem)}/`)
  );
};

/**
 * Pure: each split part the tree's entries name, to its original. The
 * originals are the paths the base's entries name, before any rename,
 * whose entries shrank or vanished and whose file `shrank` (deleted, or
 * smaller at its new path). A part is a new file (`isNew`: absent at the
 * base) that the base's entries never name, that `placesPart` places for
 * one original and no other, and that git renamed from nothing or from
 * that original: git sees the larger half of a split as a rename. A
 * deleted original needs two parts and one still `kept` needs one, so a
 * rename alone is no split.
 * @param {Readonly<{ now: ReadonlyMap<string, number>; old: ReadonlyMap<string, number> }>} entries
 * @param {Readonly<{ isNew: (path: string) => boolean; kept: (path: string) => boolean; renamedFrom: (path: string) => string | undefined; shrank: (path: string) => boolean }>} files
 * @returns {ReadonlyMap<string, string>}
 */
export const splitsOf = (
  { now, old },
  { isNew, kept, renamedFrom, shrank },
) => {
  const named = new Set([...old.keys()].flatMap(pathsIn));
  const originals = [...named].filter(
    (path) => countOn(now, path) < countOn(old, path) && shrank(path),
  );
  const claimed = [...new Set([...now.keys()].flatMap(pathsIn))].flatMap(
    (part) => {
      if (named.has(part) || !isNew(part)) return [];
      const claims = originals.filter((path) => placesPart(path, part));
      const source = renamedFrom(part);
      return claims.length === 1 &&
        (source === undefined || source === claims[0])
        ? [/** @type {const} */ ([part, claims[0] ?? ""])]
        : [];
    },
  );
  // A deleted original needs two parts and a kept one one, so a rename
  // alone, or one new file beside a deleted original, is no split.
  /** @param {string} path */
  const partsOf = (path) => claimed.filter(([, of]) => of === path).length;
  return new Map(
    claimed.filter(([, path]) => partsOf(path) >= (kept(path) ? 1 : 2)),
  );
};

/**
 * Each folded entry's count and the split parts folded into it.
 * @typedef {ReadonlyMap<string, Readonly<{ count: number; parts: ReadonlyArray<string> }>>} Folds
 */

/**
 * The tree's entries with each split part's path replaced by its
 * original's, and the parts folded into each entry.
 * @param {ReadonlyMap<string, number>} now
 * @param {ReadonlyMap<string, string>} splits
 * @returns {Folds}
 */
const folded = (now, splits) =>
  [...now].reduce((folds, [entry, count]) => {
    const at = moved(entry, splits);
    const prior = folds.get(at) ?? { count: 0, parts: [] };
    const parts = pathsIn(entry).filter((path) => splits.has(path));
    return folds.set(at, {
      count: prior.count + count,
      parts: [...new Set([...prior.parts, ...parts])],
    });
  }, /** @type {Map<string, { count: number; parts: ReadonlyArray<string> }>} */ (new Map()));

/**
 * Every way the working tree's entries grew past the base's, as a message
 * that names the file, the entry and the fix; an entry a split folded
 * names its parts too.
 * @param {Baseline} baseline @param {ReadonlyMap<string, number>} old
 * @param {Folds} folds the tree's entries, folded
 * @returns {ReadonlyArray<string>}
 */
const growthPast = (baseline, old, folds) =>
  [...folds].flatMap(([entry, { count, parts }]) => {
    const allowed = old.get(entry) ?? 0;
    if (count <= allowed) return [];
    const across =
      parts.length === 0 ? "" : ` with its split parts ${parts.join(", ")}`;
    return [
      allowed === 0
        ? `${baseline.path}: "${entry}" is new since the base${across}; ${fix}`
        : `${baseline.path}: "${entry}" grew from ${String(allowed)} to ${String(count)}${across}; ${fix}`,
    ];
  });

/**
 * How the tree's `opens` date moved past the base's: it may stay, move
 * earlier or go, never move later. Where the base has no date, it may
 * appear when `introducible`, which means the base's copy of this check does
 * not name it yet, and never otherwise.
 * @param {Baseline} baseline
 * @param {Readonly<{ after: unknown; before: unknown; introducible: boolean }>} sides
 * @returns {ReadonlyArray<string>}
 */
export const dateMoves = ({ opens, path }, sides) =>
  opens === undefined ? [] : dateFieldMoves(path, opens.until, sides);

/**
 * How the tree's date in the field `until` moved past the base's, as
 * `dateMoves` reads it: stay, move earlier or go, never move later, and
 * appear when `introducible`, never otherwise.
 * @param {string} path @param {string} until
 * @param {Readonly<{ after: unknown; before: unknown; introducible: boolean }>} sides
 * @returns {ReadonlyArray<string>}
 */
const dateFieldMoves = (path, until, { after, before, introducible }) => {
  if (!isRecord(after)) return [];
  const later = after[until];
  if (later === undefined) return [];
  const earlier = isRecord(before) ? before[until] : undefined;
  if (earlier === undefined)
    return introducible
      ? []
      : [`${path}: "${until}" is new since the base; ${fix}`];
  return later === earlier ||
    (isCalendarDate(later) && isCalendarDate(earlier) && later < earlier)
    ? []
    : [
        `${path}: "${until}" moved from ${String(earlier)} to ${String(later)}; ${fix}`,
      ];
};

/**
 * Pure: every way a baseline grew since the base, as a message that
 * names the file, the entry and the fix. Without the base's check to
 * read, an `opens` date the base lacks counts as new.
 * @param {Baseline} baseline @param {unknown} before the base's document
 * @param {unknown} after the working tree's document
 * @returns {ReadonlyArray<string>}
 */
export const growthOf = (baseline, before, after) => [
  ...dateMoves(baseline, { after, before, introducible: false }),
  ...growthPast(
    baseline,
    entriesOf(before, valuedOf(baseline)),
    folded(entriesOf(after, valuedOf(baseline)), new Map()),
  ),
];

/**
 * A development dependency's version in a package manifest's text.
 * @param {string | undefined} text @param {string} dependency
 * @returns {unknown}
 */
const pinnedVersion = (text, dependency) => {
  if (text === undefined) return text;
  const { devDependencies } =
    /** @type {{ devDependencies?: Record<string, unknown> }} */ (
      JSON.parse(text)
    );
  return devDependencies?.[dependency];
};

/**
 * Whether the pinned version differs from the base's, both sides naming one.
 * @param {Reseed} reseed
 * @param {(path: string) => string | undefined} atBase
 * @param {(path: string) => string | undefined} inTree
 */
const upgradedSince = (reseed, atBase, inTree) => {
  const based =
    atBase(reseed.pin) ??
    (reseed.formerPin === undefined ? undefined : atBase(reseed.formerPin));
  const before = pinnedVersion(based, reseed.dependency);
  const after = pinnedVersion(inTree(reseed.pin), reseed.dependency);
  return before !== undefined && after !== undefined && before !== after;
};

/**
 * The sections a baseline lets grow on `today` (`YYYY-MM-DD`, UTC): its
 * `opens` section while the base document's date holds.
 * @param {Baseline} baseline @param {unknown} before the base's document
 * @param {string} today @returns {ReadonlyArray<string>}
 */
export const openSections = ({ opens }, before, today) => {
  if (opens === undefined || !isRecord(before)) return [];
  const until = before[opens.until];
  return isCalendarDate(until) && isCalendarDate(today) && today <= until
    ? [opens.section]
    : [];
};

/**
 * A document without the top-level sections an upgrade re-seeded.
 * @param {unknown} document @param {ReadonlyArray<string>} sections
 * @returns {unknown}
 */
const without = (document, sections) =>
  typeof document === "object" && document !== null && !Array.isArray(document)
    ? Object.fromEntries(
        Object.entries(document).filter(([key]) => !sections.includes(key)),
      )
    : document;

/**
 * @param {unknown} value
 * @returns {value is Readonly<Record<string, unknown>>}
 */
const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The working tree's document without the new rules of each rule section,
 * which seed their first counts. A rule the base lists, or one it defines
 * (`definedAtBase`), is not new. A document or section that is no object
 * stays whole, for the comparison to judge.
 * @param {unknown} before @param {unknown} after
 * @param {Readonly<{ definedAtBase: (rule: string) => boolean; sections: ReadonlyArray<string> }>} rules
 * @returns {unknown}
 */
export const withoutNewRules = (before, after, { definedAtBase, sections }) => {
  if (!isRecord(after)) return after;
  const base = isRecord(before) ? before : {};
  return sections.reduce((document, section) => {
    const rules = document[section];
    if (!isRecord(rules)) return document;
    const listed = base[section];
    const known = isRecord(listed) ? listed : {};
    return {
      ...document,
      [section]: Object.fromEntries(
        Object.entries(rules).filter(
          ([rule]) => Object.hasOwn(known, rule) || definedAtBase(rule),
        ),
      ),
    };
  }, after);
};

/**
 * The top-level sections a comparison skips: those an upgrade re-seeded,
 * and the section the base's date still opens.
 * @param {Baseline} baseline
 * @param {Readonly<{ base: Readonly<{ read: (path: string) => string | undefined; today: string }>; inTree: (path: string) => string | undefined; old: unknown }>} sides
 * @returns {ReadonlyArray<string>}
 */
const skippedSections = (baseline, { base, inTree, old }) => {
  const { reseed } = baseline;
  const upgraded =
    reseed !== undefined && upgradedSince(reseed, base.read, inTree);
  return [
    ...(upgraded ? reseed.sections : []),
    ...openSections(baseline, old, base.today),
  ];
};

/**
 * Whether the base's copy of this check does not name the baseline's
 * `opens` date yet, so the date may first appear.
 * @param {Baseline} baseline @param {Readonly<{ names: (text: string) => boolean }>} base
 */
const introducibleAt = ({ opens }, base) =>
  opens !== undefined && !base.names(`"${opens.until}"`);

/**
 * The tree's document as the comparison reads it: a rule ledger leaves out
 * the new rules that seed their first counts.
 * @param {Baseline} baseline
 * @param {Readonly<{ base: Readonly<{ defines: (sources: string, rule: string) => boolean }>; now: unknown; old: unknown }>} sides
 * @returns {unknown}
 */
const treeSide = ({ rules }, { base, now, old }) =>
  rules === undefined
    ? now
    : withoutNewRules(old, now, {
        definedAtBase: (rule) => base.defines(rules.sources, rule),
        sections: rules.sections,
      });

/**
 * @typedef {Readonly<{ defines: (sources: string, rule: string) => boolean; isNew: (path: string) => boolean; landed: boolean; names: (text: string) => boolean; read: (path: string) => string | undefined; renames: ReadonlyMap<string, string> | undefined; today: string }>} Base
 */

/**
 * Whether an original's file shrank: deleted, or smaller in the tree. An
 * original git sees as renamed shrinks at its new path, which must sit
 * where `placesPart` puts a part.
 * @param {(path: string) => string | undefined} atBase
 * @param {(path: string) => string | undefined} inTree
 * @param {ReadonlyMap<string, string>} renames
 * @returns {(path: string) => boolean}
 */
const shrankAt = (atBase, inTree, renames) => (path) => {
  const before = atBase(path);
  const to = renames.get(path);
  if (before === undefined || (to !== undefined && !placesPart(path, to)))
    return false;
  const after = inTree(to ?? path);
  return after === undefined || after.length < before.length;
};

/**
 * The split parts the base document lets carry entries, and a warning for
 * those a landed change carried after the date. A missing or malformed
 * date (read at the base) carries nothing. Until the date (UTC,
 * inclusive) every pure split carries. After it none does, except on a
 * landed change, where they carry and warn so the default branch never
 * fails on a date.
 * @param {Baseline} baseline @param {unknown} old the base's document
 * @param {Readonly<{ base: Base; inTree: (path: string) => string | undefined; now: ReadonlyMap<string, number>; was: ReadonlyMap<string, number> }>} sides
 * @returns {Readonly<{ splits: ReadonlyMap<string, string>; warnings: ReadonlyArray<string> }>}
 */
const carriesOf = (baseline, old, { base, inTree, now, was }) => {
  const until = isRecord(old) ? old[splitDate] : undefined;
  if (!isCalendarDate(until)) return { splits: new Map(), warnings: [] };
  const { isNew, landed, read, renames, today } = base;
  const open = isCalendarDate(today) && today <= until;
  // Without git's renames, a file renamed in would look like a part.
  if ((!open && !landed) || renames === undefined)
    return { splits: new Map(), warnings: [] };
  const sources = new Map([...renames].map(([from, to]) => [to, from]));
  const splits = splitsOf(
    { now, old: was },
    {
      isNew,
      kept: (path) => inTree(path) !== undefined,
      renamedFrom: (path) => sources.get(path),
      shrank: shrankAt(read, inTree, renames),
    },
  );
  if (open || splits.size === 0) return { splits, warnings: [] };
  return {
    splits,
    warnings: [
      `::warning::Shrink-only baselines: ${String(splits.size)} split part(s) carry entries in ${baseline.path} after ${splitDate} (${until}); fix their code (docs/contributing/development.mdx#baselines-never-grow)`,
    ],
  };
};

/**
 * The entries a comparison reads: the base's before any rename, the
 * tree's, and the split parts the base's date lets carry.
 * @param {Baseline} baseline @param {Base} base
 * @param {Readonly<{ inTree: (path: string) => string | undefined; now: unknown; old: unknown }>} sides
 */
const sidesOf = (baseline, base, { inTree, now, old }) => {
  const skipped = skippedSections(baseline, { base, inTree, old });
  const valued = valuedOf(baseline);
  const entries = entriesOf(without(old, skipped), valued);
  const tree = entriesOf(
    without(treeSide(baseline, { base, now, old }), skipped),
    valued,
  );
  const carries = carriesOf(baseline, old, {
    base,
    inTree,
    now: tree,
    was: entries,
  });
  return { carries, entries, tree };
};

/**
 * How the baseline's dates moved: the `opens` date and the split date.
 * @param {Baseline} baseline @param {Base} base
 * @param {Readonly<{ after: unknown; before: unknown }>} sides
 * @returns {ReadonlyArray<string>}
 */
const datesMoved = (baseline, base, sides) => [
  ...dateMoves(baseline, {
    ...sides,
    introducible: introducibleAt(baseline, base),
  }),
  ...dateFieldMoves(baseline.path, splitDate, {
    ...sides,
    introducible: !base.names(`"${splitDate}"`),
  }),
];

/**
 * One baseline's growth between its two versions; a file missing from
 * either side gives none.
 * @param {Baseline} baseline @param {Base} base
 * @param {(path: string) => string | undefined} inTree
 * @returns {ReadonlyArray<string>}
 */
const findingsOf = (baseline, base, inTree) => {
  const { path } = baseline;
  const before = base.read(path);
  const after = inTree(path);
  if (before === undefined || after === undefined) return [];
  const old = /** @type {unknown} */ (JSON.parse(before));
  const now = /** @type {unknown} */ (JSON.parse(after));
  const { carries, entries, tree } = sidesOf(baseline, base, {
    inTree,
    now,
    old,
  });
  // A renamed file's entries count at its new path, and no longer at the
  // old, unless the rename is the larger half of a split.
  const originals = new Set(carries.splits.values());
  const renames = new Map(
    [...(base.renames ?? [])].filter(([from]) => !originals.has(from)),
  );
  return [
    ...datesMoved(baseline, base, { after: now, before: old }),
    ...growthPast(
      baseline,
      movedEntries(entries, renames),
      folded(tree, carries.splits),
    ),
    ...carries.warnings,
  ];
};

/**
 * The files git sees as renamed between the commit `since` and the
 * working tree, each old path to its new one, or undefined when the diff
 * fails: then a moved file's entries count as new and no split carries,
 * so the check fails closed.
 * @param {string} root @param {string} since
 * @returns {ReadonlyMap<string, string> | undefined}
 */
const renamesSince = (root, since) => {
  const diff = runGit(root, [
    "diff",
    "--find-renames",
    "--diff-filter=R",
    "--name-status",
    "-z",
    since,
  ]);
  if (diff.signal !== null || diff.status !== 0) return;
  // Each rename is three fields: its status, the old path and the new one.
  const fields = diff.stdout.split("\0");
  return new Map(
    Array.from({ length: Math.floor(fields.length / 3) }, (_, index) => [
      fields[index * 3 + 1] ?? "",
      fields[index * 3 + 2] ?? "",
    ]),
  );
};

/**
 * Whether a path is absent from the commit `since`: `git ls-tree` ran
 * cleanly and listed nothing. A git failure or a signal says no, so a
 * split part fails closed.
 * @param {string} root @param {string} since
 * @returns {(path: string) => boolean}
 */
const absentAt = (root, since) => (path) => {
  const listed = runGit(root, [
    "ls-tree",
    "-z",
    "--name-only",
    since,
    "--",
    path,
  ]);
  return listed.signal === null && listed.status === 0 && listed.stdout === "";
};

/**
 * Whether the commit `since` holds `text` under `path`. A clean search that
 * found nothing says no; a missing path, a git failure or a signal counts as
 * yes, so a seed or a returning date fails closed.
 * @param {string} root @param {string} since
 * @returns {(path: string, text: string) => boolean}
 */
const holdsAt = (root, since) => (path, text) => {
  const held = runGit(root, ["cat-file", "-e", `${since}:${path}`]);
  if (held.signal !== null || held.status !== 0) return true;
  const searched = runGit(root, [
    "grep",
    "--quiet",
    "--fixed-strings",
    text,
    since,
    "--",
    path,
  ]);
  return searched.signal !== null || searched.status !== 1;
};

/**
 * A file's text at the commit `since`, or undefined.
 * @param {string} root @param {string} since
 * @returns {(path: string) => string | undefined}
 */
const shownAt = (root, since) => (path) => {
  const shown = runGit(root, ["show", `${since}:${path}`]);
  return shown.status === 0 ? shown.stdout : undefined;
};

/**
 * Every finding for the working tree against the merge base of `base`; a
 * line that starts with `::warning::` is a CI warning, not a failure.
 * `today` is the UTC date (`YYYY-MM-DD`) and `landed` says the change is
 * already on `main` (`landedRun`).
 * @param {string} root @param {string} base
 * @param {Readonly<{ landed?: boolean; today?: string }>} [when]
 * @returns {ReadonlyArray<string>}
 */
export const checkShrinkOnly = (
  root,
  base,
  { landed = false, today = new Date().toISOString().slice(0, 10) } = {},
) => {
  const mergeBase = runGit(root, ["merge-base", base, "HEAD"]);
  if (mergeBase.status !== 0)
    return [`Shrink-only baselines: no merge base with ${base}; fetch it`];
  const since = mergeBase.stdout.trim();
  /** @param {string} path the file in the working tree, or undefined */
  const inTree = (path) =>
    existsSync(join(root, path))
      ? readFileSync(join(root, path), "utf8")
      : undefined;
  const holds = holdsAt(root, since);
  /** @type {Base} */
  const context = {
    // Rule sources name a rule `maia-effect/x` as "x".
    defines: (/** @type {string} */ sources, /** @type {string} */ rule) =>
      holds(sources, `"${rule.split("/").at(-1) ?? rule}"`),
    isNew: absentAt(root, since),
    landed,
    // The base's copy of this check names the dates it already opened.
    names: (/** @type {string} */ text) =>
      holds("scripts/quality/shrink-only.mjs", text),
    read: shownAt(root, since),
    renames: renamesSince(root, since),
    today,
  };
  return baselines.flatMap((baseline) => findingsOf(baseline, context, inTree));
};

/**
 * The exit code for a check's lines: a warning alone passes.
 * @param {ReadonlyArray<string>} lines
 */
export const exitCodeOf = (lines) =>
  lines.some((line) => !line.startsWith("::warning::")) ? 1 : 0;

/**
 * Whether a run checks a change already on `main`: a GitHub Actions push
 * to `main`. A local run, a pull request, a merge group or a push to
 * another branch has not landed.
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 */
export const landedRun = (environment) =>
  environment.GITHUB_ACTIONS === "true" &&
  environment.GITHUB_EVENT_NAME === "push" &&
  environment.GITHUB_REF === "refs/heads/main";

if (isDirectRun(import.meta.url)) {
  const { base, required } = comparisonBase(process.env);
  const readable =
    runGit(repositoryRoot, ["cat-file", "-e", `${base}^{commit}`]).status === 0;
  if (readable) {
    const findings = checkShrinkOnly(repositoryRoot, base, {
      landed: landedRun(process.env),
    });
    findings.forEach((finding) => {
      if (finding.startsWith("::warning::")) console.info(finding);
      else console.error(finding);
    });
    process.exitCode = exitCodeOf(findings);
    if (process.exitCode === 0)
      console.info(
        `Shrink-only baselines: ${String(baselines.length)} files, none grew since ${base}.`,
      );
  } else {
    const note = `Shrink-only baselines: the base ${base} is not in this clone, so the baselines cannot be compared with it.`;
    if (required) {
      console.error(`${note} Fetch it.`);
      process.exitCode = 1;
    } else console.info(note);
  }
}
