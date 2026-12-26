import console from "node:console";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import {
  carriedAcrossSplits,
  renameDiff,
  splitsSince,
} from "../baseline-splits/baseline-splits.mjs";
import { checkPolicyCarry } from "../baseline-splits/policy-carry.mjs";
import { runGit } from "../change-scope.mjs";
import { checkFolderGrowth } from "../folder-growth/folder-growth.mjs";
import { isCalendarDate } from "../import-graph/dependency-graph.mjs";
import { comparisonBase } from "../test-policy/known-test-failures.mjs";

/**
 * Baselines never grow (docs/contributing/development.mdx#baselines-never-grow).
 * The tree checks hold the code to each legacy baseline; this check holds
 * each baseline file to its own version at the merge base, so a change
 * cannot add a violation and raise the baseline to match. Every entry
 * counts: a count, a list item, an object's key. An entry the base lacks,
 * or a count above the base's, fails. A file the base lacks is new and
 * passes. An entry on a file git sees as renamed since the base counts at
 * the file's new path, so a move carries its entries and adds none. A
 * split moves entries too: `baseline-splits.mjs` says when an entry may
 * take a new file's path. The known test failures and the instruction
 * budgets have their own base checks and are not listed here. The Effect
 * allow-list has one too, in `policy-carry.mjs`.
 *
 * It also runs the folder-growth check: no folder goes over 10 direct files,
 * no folder over the limit gains one, and no code file is new or grows over
 * 400 lines (`folder-growth/folder-growth.mjs`).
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
 *
 * `keysAt` names the folder the file's top-level keys count from, so a file
 * renamed under it carries its entries to its new key.
 *
 * `byTarget` names a section whose list items are `<kind> <target>`; its
 * entries match by member and target, and a changed kind adds none, as in
 * the dependency graph's own check. Every other section stays exact.
 * @typedef {Readonly<{ byTarget?: string; keysAt?: string; opens?: Opening; path: string; reseed?: Reseed; rules?: RuleLedger }>} Baseline
 */

/** @type {ReadonlyArray<Baseline>} */
export const baselines = [
  {
    path: "scripts/quality/lint-policy/lint-policy-baseline.json",
    rules: {
      sections: ["effectBoundaries", "sourceOrganization", "testQuality"],
      sources: "scripts/eslint",
    },
  },
  {
    // A part that folds into its original may record another kind for an edge.
    byTarget: "cycles › withTypes",
    // Split parts may join a recorded cycle until the size sprint ends.
    opens: { section: "splitParts", until: "pureSplitsJoinCyclesUntil" },
    path: "scripts/quality/import-graph/dependency-graph-baseline.json",
  },
  { path: "scripts/quality/import-graph/reachable-files-baseline.json" },
  // The tests CI leaves out of the web E2E job (apps/web/config/playwright.config.ts).
  { keysAt: "apps/web/e2e", path: "apps/web/config/ci-exclusions.json" },
  { path: "scripts/quality/shrink/type-escapes-baseline.json" },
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
 * Fields that describe a file or a program rather than list what it
 * excuses: a schema version, an entry file, the tool version and the date
 * the dependency graph's pure-split allowance ends (a date, not an entry).
 */
const ignored = new Set([
  "entry",
  "pureSplitsJoinCyclesUntil",
  "schemaVersion",
  "scriptc",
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

/**
 * The renames, plus those of the files under the baseline's `keysAt`
 * folder, each old and new path cut to that folder.
 * @param {Baseline} baseline @param {ReadonlyMap<string, string>} renames
 * @returns {ReadonlyMap<string, string>}
 */
const renamesFor = ({ keysAt }, renames) => {
  if (keysAt === undefined) return renames;
  const prefix = `${keysAt}/`;
  const relative = [...renames]
    .filter(([old, now]) => old.startsWith(prefix) && now.startsWith(prefix))
    .map(
      ([old, now]) =>
        /** @type {const} */ ([
          old.slice(prefix.length),
          now.slice(prefix.length),
        ]),
    );
  return new Map([...renames, ...relative]);
};

/** The sections whose string values are data. @param {Baseline} baseline */
const valuedOf = ({ opens }) =>
  new Set(opens === undefined ? [] : [opens.section]);

/**
 * The identity of an entry: in the `byTarget` section,
 * `<section> › <member> › <kind> <target>` without its kind; any other
 * entry, whole.
 * @param {Baseline} baseline @param {string} entry
 */
const identityOf = ({ byTarget }, entry) => {
  if (byTarget === undefined || !entry.startsWith(`${byTarget} › `))
    return entry;
  const edge = entry.lastIndexOf(" › ") + " › ".length;
  const target = entry.indexOf(" ", edge) + 1;
  return target === 0 ? entry : `${entry.slice(0, edge)}${entry.slice(target)}`;
};

/**
 * The base's entries by identity: a member's two kinds of one target count
 * once, as a file pair is one edge.
 * @param {Baseline} baseline @param {ReadonlyMap<string, number>} entries
 * @returns {ReadonlyMap<string, number>}
 */
const byIdentity = (baseline, entries) =>
  [...entries].reduce((known, [entry, count]) => {
    const identity = identityOf(baseline, entry);
    return known.set(identity, Math.max(known.get(identity) ?? 0, count));
  }, /** @type {Map<string, number>} */ (new Map()));

/** The fix every growth message names. */
const fix =
  "fix the code instead; a baseline never grows (docs/contributing/development.mdx#baselines-never-grow)";

/**
 * Every way the working tree's document grew past the base's entries, as a
 * message that names the file, the entry and the fix.
 * @param {Baseline} baseline @param {ReadonlyMap<string, number>} old
 * the base's entries by identity
 * @param {unknown} after @returns {ReadonlyArray<string>}
 */
const growthPast = (baseline, old, after) =>
  [...entriesOf(after, valuedOf(baseline))].flatMap(([entry, count]) => {
    const allowed = old.get(identityOf(baseline, entry)) ?? 0;
    if (count <= allowed) return [];
    return [
      allowed === 0
        ? `${baseline.path}: "${entry}" is new since the base; ${fix}`
        : `${baseline.path}: "${entry}" grew from ${String(allowed)} to ${String(count)}; ${fix}`,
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
export const dateMoves = ({ opens, path }, { after, before, introducible }) => {
  if (opens === undefined || !isRecord(after)) return [];
  const later = after[opens.until];
  if (later === undefined) return [];
  const earlier = isRecord(before) ? before[opens.until] : undefined;
  if (earlier === undefined)
    return introducible
      ? []
      : [`${path}: "${opens.until}" is new since the base; ${fix}`];
  return later === earlier ||
    (isCalendarDate(later) && isCalendarDate(earlier) && later < earlier)
    ? []
    : [
        `${path}: "${opens.until}" moved from ${String(earlier)} to ${String(later)}; ${fix}`,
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
    byIdentity(baseline, entriesOf(before, valuedOf(baseline))),
    after,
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
 * The entries the tree may hold, by identity. A renamed file's entries count
 * at its new path and no longer at the old one, and a split's new files count
 * up to what their originals freed. Both sides fold to one entry per edge
 * before the split, because an edge that changes kind frees nothing. The
 * entries of a valued section link files and stay where they are.
 * @param {Baseline} baseline
 * @param {Readonly<{ renames: ReadonlyMap<string, string>; splits: import("../baseline-splits/baseline-splits.mjs").Splits }>} base
 * @param {Readonly<{ old: unknown; tree: unknown }>} documents
 * @returns {ReadonlyMap<string, number>}
 */
const allowedEntries = (baseline, base, { old, tree }) => {
  const valued = valuedOf(baseline);
  const moved = byIdentity(
    baseline,
    movedEntries(entriesOf(old, valued), renamesFor(baseline, base.renames)),
  );
  // Keys that count from a folder carry by rename alone, never by a split.
  if (baseline.keysAt !== undefined) return moved;
  /** @param {ReadonlyMap<string, number>} entries */
  const movable = (entries) =>
    new Map(
      [...entries].filter(
        ([entry]) =>
          ![...valued].some((section) => entry.startsWith(`${section} › `)),
      ),
    );
  return new Map([
    ...moved,
    ...carriedAcrossSplits(
      movable(moved),
      movable(byIdentity(baseline, entriesOf(tree, valued))),
      base.splits,
    ),
  ]);
};

/**
 * One baseline's growth between its two versions; a file missing from
 * either side gives none.
 * @param {Baseline} baseline
 * @param {Readonly<{ defines: (sources: string, rule: string) => boolean; names: (text: string) => boolean; read: (path: string) => string | undefined; renames: ReadonlyMap<string, string>; splits: import("../baseline-splits/baseline-splits.mjs").Splits; today: string }>} base
 * @param {(path: string) => string | undefined} inTree
 * @returns {ReadonlyArray<string>}
 */
const findingsOf = (baseline, base, inTree) => {
  const { path } = baseline;
  const before = base.read(path);
  const after = inTree(path);
  if (before === undefined || after === undefined) return [];
  const old = /** @type {unknown} */ (JSON.parse(before));
  const skipped = skippedSections(baseline, { base, inTree, old });
  const now = /** @type {unknown} */ (JSON.parse(after));
  const tree = without(treeSide(baseline, { base, now, old }), skipped);
  const known = allowedEntries(baseline, base, {
    old: without(old, skipped),
    tree,
  });
  return [
    ...dateMoves(baseline, {
      after: now,
      before: old,
      introducible: introducibleAt(baseline, base),
    }),
    ...growthPast(baseline, known, tree),
  ];
};

/**
 * The files git sees as renamed between the commit `since` and the
 * working tree, each old path to its new one. A failed or warned git
 * call finds none, so a moved file's entries count as new and the check
 * fails closed.
 * @param {string} root @param {string} since
 * @returns {ReadonlyMap<string, string>}
 */
const renamesSince = (root, since) => {
  const diff = renameDiff(runGit, root, [
    "--diff-filter=R",
    "--name-status",
    "-z",
    since,
  ]);
  if (diff === undefined) return new Map();
  // Each rename is three fields: its status, the old path and the new one.
  const fields = diff.split("\0");
  return new Map(
    Array.from({ length: Math.floor(fields.length / 3) }, (_, index) => [
      fields[index * 3 + 1] ?? "",
      fields[index * 3 + 2] ?? "",
    ]),
  );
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
 * How the working tree moved files since the commit `since`: the renames
 * git sees, and the splits ([baseline-splits.mjs](./baseline-splits/baseline-splits.mjs)).
 * @param {string} root @param {string} since
 */
const movesSince = (root, since) => ({
  renames: renamesSince(root, since),
  splits: splitsSince(root, since),
});

/**
 * The reader of the working tree's files: a path's text, or undefined.
 * @param {string} root
 * @returns {(path: string) => string | undefined}
 */
const treeReader = (root) => (path) =>
  existsSync(join(root, path))
    ? readFileSync(join(root, path), "utf8")
    : undefined;

/**
 * Every finding for the working tree against the merge base of `base`.
 * @param {string} root @param {string} base @param {string} [today] `YYYY-MM-DD`, UTC
 * @returns {ReadonlyArray<string>}
 */
export const checkShrinkOnly = (
  root,
  base,
  today = new Date().toISOString().slice(0, 10),
) => {
  const mergeBase = runGit(root, ["merge-base", base, "HEAD"]);
  if (mergeBase.status !== 0)
    return [`Shrink-only baselines: no merge base with ${base}; fetch it`];
  const since = mergeBase.stdout.trim();
  /** @param {string} path the file at the merge base, or undefined */
  const atBase = (path) => {
    const shown = runGit(root, ["show", `${since}:${path}`]);
    return shown.status === 0 ? shown.stdout : undefined;
  };
  const inTree = treeReader(root);
  const holds = holdsAt(root, since);
  const context = {
    // Rule sources name a rule `maia-effect/x` as "x".
    defines: (/** @type {string} */ sources, /** @type {string} */ rule) =>
      holds(sources, `"${rule.split("/").at(-1) ?? rule}"`),
    // The base's copy of this check names the dates it already opened.
    names: (/** @type {string} */ text) =>
      holds("scripts/quality/shrink/shrink-only.mjs", text),
    read: atBase,
    ...movesSince(root, since),
    today,
  };
  return [
    ...baselines.flatMap((baseline) => findingsOf(baseline, context, inTree)),
    ...checkFolderGrowth(root, since),
  ];
};

if (isDirectRun(import.meta.url)) {
  // An argument names another repository, as the tests of the check use.
  const root = process.argv[2] ?? repositoryRoot;
  const { base, required } = comparisonBase(process.env);
  const readable =
    runGit(root, ["cat-file", "-e", `${base}^{commit}`]).status === 0;
  if (readable) {
    const findings = [
      ...checkShrinkOnly(root, base),
      ...checkPolicyCarry(root, base),
    ];
    findings.forEach((finding) => {
      console.error(finding);
    });
    if (findings.length > 0) process.exitCode = 1;
    else
      console.info(
        `Shrink-only baselines: ${String(baselines.length)} files and the effect-boundaries allow-list, none grew since ${base}; no folder or code file past its limit.`,
      );
  } else {
    const note = `Shrink-only baselines: the base ${base} is not in this clone, so the baselines, the folder sizes and the code file sizes cannot be compared with it.`;
    if (required) {
      console.error(`${note} Fetch it.`);
      process.exitCode = 1;
    } else console.info(note);
  }
}
