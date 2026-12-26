import { readFileSync, realpathSync } from "node:fs";
import { resolve, sep } from "node:path";

import { manifestPath, plantedFixture } from "../genericity/genericity.mjs";

import { gitText } from "./history.mjs";
import { identityClass, maskAddress } from "./identity.mjs";

/**
 * The checks of `pnpm public:check` that judge what the history pass and
 * HEAD hold, plus the owner's confirmations. Each returns its findings and
 * counts; none prints a term, and an address prints masked.
 */

/** @typedef {import("./hosted.mjs").Finding} Finding */
/** @typedef {import("./history.mjs").History} History */
/**
 * @typedef {Readonly<{
 *   afterFlip: ReadonlyArray<Finding>;
 *   counts: Readonly<Record<string, number>>;
 *   findings: ReadonlyArray<Finding>;
 *   id: string;
 *   ok: boolean;
 * }>} CheckResult
 * @typedef {Readonly<{ mode: string; object: string; path: string; type: string }>} TreeEntry
 * @typedef {(commits: ReadonlyArray<string>) => (commit: string) => string} Namer
 * @typedef {Readonly<{
 *   findTerms: import("./history.mjs").TermFinder;
 *   matchesTerm: (text: string) => boolean;
 *   problem: string;
 * }>} Terms
 */

/** The confirmations the flip waits for: two revocations, two owner answers. */
export const confirmationIds = ["R1", "R2", "O1", "O2"];

/** Where the contributor guide explains the inputs. */
export const guide =
  'see "Public readiness" in docs/contributing/development.mdx';

/**
 * `afterFlip` holds what pre-flip mode defers: listed, never failing.
 * @param {string} id @param {ReadonlyArray<Finding>} findings
 * @param {Readonly<Record<string, number>>} [counts]
 * @returns {CheckResult}
 */
export const check = (id, findings, counts = {}) => ({
  afterFlip: [],
  counts: { ...counts, findings: findings.length },
  findings,
  id,
  ok: findings.length === 0,
});

/** @param {string} object */
export const short = (object) => object.slice(0, 12);

/** @param {string} path */
const realOrResolved = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

/**
 * Whether a file sits in one of the repositories: the checkout running the
 * check or the one it scans.
 * @param {string} file @param {ReadonlyArray<string>} roots
 */
export const insideRepository = (file, roots) => {
  const path = realOrResolved(file);
  return roots.some((root) => {
    const base = realOrResolved(root);
    return path === base || path.startsWith(`${base}${sep}`);
  });
};

/** @param {string} gitDirectory @param {string} object */
export const blobText = (gitDirectory, object) =>
  gitText(gitDirectory, ["cat-file", "blob", object]);

/**
 * Check 1: every author, committer, tagger and trailer address fits a rule.
 * @param {History} history @param {ReadonlySet<string>} mailmap @param {Namer} namer
 */
export const identityCheck = (history, mailmap, namer) => {
  /** @type {Record<string, number>} */
  const counts = {};
  /** @type {Map<string, { address: string; count: number; object: string; role: string }>} */
  const rejected = new Map();
  history.identities.forEach(({ address, object, role }) => {
    const kind = identityClass(role, address, { mailmap });
    const key =
      kind === "" ? `${role}\n${address.toLowerCase()}` : `${role}: ${kind}`;
    if (kind !== "") counts[key] = (counts[key] ?? 0) + 1;
    else if (rejected.has(key)) (rejected.get(key) ?? { count: 0 }).count += 1;
    else rejected.set(key, { address, count: 1, object, role });
  });
  const name = namer([...rejected.values()].map(({ object }) => object));
  const fix =
    "the history stays as it is: list a maintainer's GitHub noreply address in .mailmap; any other address is the owner's decision before the flip";
  return check(
    "identity",
    [...rejected.values()].map(({ address, count, object, role }) => ({
      fix,
      problem: `${role} address ${maskAddress(address)} is not allowed (${String(count)} time(s))`,
      where: name(object),
    })),
    counts,
  );
};

/** A test or fixture file, whose made-up addresses stay. */
const testPath =
  /(?:^|\/)(?:__fixtures__|fixtures|test)\/|\.(?:spec|test)\.[^/]+$/u;

/**
 * Blobs a person read and found to hold no mailbox, by full blob ID. An ID is
 * the hash of the bytes, so an entry exempts these bytes and no other file,
 * path or later change. Read the blob before you add one.
 */
export const reviewedBlobs = new Set([
  // A pull request screenshot (a PNG of 34,331 bytes): seven random bytes of
  // its compressed pixel data fit the address pattern, with a one-character
  // local part and label and no real top-level domain. It has no text chunk.
  "108f572fbd53b6989c2c71a8fef7f393ee0331e4",
]);

/**
 * The address hits to judge: those outside the `reviewed` blobs, and in a
 * test or fixture file those that an author, committer, tagger or trailer of
 * the history carries, as the objects hold it (before `.mailmap`).
 * @param {History} history @param {ReadonlySet<string>} reviewed
 */
const judgedHits = (history, reviewed) => {
  const people = new Set(
    history.identities.map(({ address }) => address.toLowerCase()),
  );
  return history.addressHits.filter(
    ({ address, object, path }) =>
      !reviewed.has(object) &&
      (!testPath.test(path) || people.has(address.toLowerCase())),
  );
};

/**
 * Check 2 with the `reviewed` blobs exempt.
 * @param {ReadonlySet<string>} reviewed
 * @returns {(history: History, namer: Namer, safePath: (path: string) => string) => CheckResult}
 */
export const addressCheckExcept = (reviewed) => (history, namer, safePath) => {
  const addressHits = judgedHits(history, reviewed);
  const name = namer(
    addressHits.filter(({ path }) => path === "").map(({ object }) => object),
  );
  const fix =
    "in the tree, use a placeholder domain (example.com, .invalid, .test); a hit in history alone is the owner's decision before the flip";
  return check(
    "addresses",
    addressHits.map(({ address, line, object, path }) => ({
      fix,
      problem: `holds the address ${maskAddress(address)}`,
      where:
        path === ""
          ? `${name(object)} message line ${String(line)}`
          : `blob ${short(object)} (${safePath(path)}) line ${String(line)}`,
    })),
    { hits: addressHits.length },
  );
};

/**
 * Check 2: no address outside placeholder domains in any blob or message,
 * except in a blob of `reviewedBlobs`. A test or fixture file may hold
 * made-up addresses; one there fails when the history carries it.
 */
export const addressCheck = addressCheckExcept(reviewedBlobs);

/**
 * The term hits as one entry per object, the lines of every term merged.
 * @param {ReadonlyArray<import("./history.mjs").TermHit>} hits
 * @returns {ReadonlyArray<import("./history.mjs").TermHit>}
 */
const byObject = (hits) => {
  /** @type {Map<string, import("./history.mjs").TermHit>} */
  const objects = new Map();
  hits.forEach((hit) => {
    const seen = objects.get(hit.object)?.lines ?? [];
    const lines = [...new Set([...seen, ...hit.lines])].sort(
      (left, right) => left - right,
    );
    objects.set(hit.object, { ...hit, lines });
  });
  return [...objects.values()];
};

/**
 * Private terms at HEAD, in a path or a file's lines.
 * @param {History} history @param {Terms} terms @param {ReadonlyArray<TreeEntry>} tree
 * @returns {ReadonlyArray<Finding>}
 */
const treeTermFindings = (history, terms, tree) => {
  const lines = new Map(
    byObject(history.termHits.filter(({ kind }) => kind === "blob")).map(
      ({ lines: found, object }) => [object, found],
    ),
  );
  const fix = "replace the private term with a generic word";
  return tree.flatMap(({ object, path }, index) => {
    if (path === plantedFixture) return [];
    const named = terms.matchesTerm(path);
    const shown = named ? `file ${String(index + 1)} of the tree` : path;
    return [
      ...(named
        ? [{ fix, problem: "its name holds a private term", where: shown }]
        : []),
      ...(lines.get(object) ?? []).map((line) => ({
        fix,
        problem: "holds a private term",
        where: `${shown}:${String(line)}`,
      })),
    ];
  });
};

/**
 * @typedef {Readonly<{ kind: string; lines: ReadonlyArray<number>; object: string; path: string }>} WorkItem
 */

/**
 * The rewrite's work list: every object a branch or tag reaches that holds a
 * private term, by kind and full object id, and every ref whose name holds
 * one, by its place in the ref list. No term prints, nor a path that holds one.
 * @param {History} history @param {Terms} terms @param {(path: string) => string} safePath
 * @returns {ReadonlyArray<WorkItem>}
 */
export const workList = (history, terms, safePath) => [
  ...byObject(history.termHits.filter(({ branchOrTag }) => branchOrTag)).map(
    ({ kind, lines, object, path }) => ({
      kind,
      lines,
      object,
      path: safePath(path),
    }),
  ),
  ...history.referenceNames.flatMap((name, index) =>
    terms.matchesTerm(name)
      ? [
          {
            kind: "ref",
            lines: [],
            object: `ref ${String(index + 1)} of ${String(history.referenceNames.length)}`,
            path: "",
          },
        ]
      : [],
  ),
];

/** @param {WorkItem} item */
const itemProblem = ({ kind, lines }) => {
  if (kind === "ref") return "its name holds a private term";
  if (kind === "tree") return "a file name in it holds a private term";
  return `holds a private term (line ${lines.join(", ")})`;
};

/** @param {WorkItem} item @param {(commit: string) => string} name */
const itemPlace = ({ kind, object, path }, name) => {
  if (kind === "commit") return `${name(object)} message`;
  const id = kind === "ref" ? object : short(object);
  return `${kind} ${id}${path === "" ? "" : ` (${path})`}`;
};

/**
 * One finding per work item.
 * @param {ReadonlyArray<WorkItem>} items @param {Namer} namer
 * @returns {ReadonlyArray<Finding>}
 */
const itemFindings = (items, namer) => {
  const name = namer(
    items.filter(({ kind }) => kind === "commit").map(({ object }) => object),
  );
  return items.map((item) => ({
    fix: "the in-place rewrite at the flip (PUB-3) removes it; --list prints the work list",
    problem: itemProblem(item),
    where: itemPlace(item, name),
  }));
};

/**
 * One finding per object that no branch or tag reaches, which a pull request
 * ref holds: the host keeps those refs, so a rewrite leaves them and the host
 * has to purge them.
 * @param {History} history @param {Namer} namer @param {(path: string) => string} safePath
 * @returns {ReadonlyArray<Finding>}
 */
const pullRefFindings = (history, namer, safePath) => {
  const hits = byObject(
    history.termHits.filter(({ branchOrTag }) => !branchOrTag),
  );
  const name = namer(
    hits.filter(({ kind }) => kind === "commit").map(({ object }) => object),
  );
  return hits.map((hit) => ({
    fix: "GitHub Support purges the cached pull refs (PUB-3), then rerun",
    problem: `${itemProblem(hit)}, reachable only from a pull request ref`,
    where: itemPlace({ ...hit, path: safePath(hit.path) }, name),
  }));
};

/**
 * Check 4: no private term at HEAD, in any ref name, or in any commit
 * message, tag message, file name or blob any ref reaches. The work list
 * holds what a branch or tag reaches; an object that pull request refs alone
 * reach fails apart.
 * @param {Readonly<{
 *   history: History;
 *   namer: Namer;
 *   safePath: (path: string) => string;
 *   terms: Terms;
 *   tree: ReadonlyArray<TreeEntry>;
 * }>} input
 */
export const termCheck = ({ history, namer, safePath, terms, tree }) => {
  if (terms.problem !== "") {
    return check("terms", [
      {
        fix: `point MAIA_GEN_DENYLIST_FILE at the private term list (${guide})`,
        problem: `unverified: ${terms.problem}`,
        where: "term list",
      },
    ]);
  }
  const inTree = treeTermFindings(history, terms, tree);
  const items = workList(history, terms, safePath);
  const inHistory = itemFindings(items, namer);
  const pullOnly = pullRefFindings(history, namer, safePath);
  return check("terms", [...inTree, ...inHistory, ...pullOnly], {
    historyHits: items.length,
    pullRequestRefOnlyHits: pullOnly.length,
    treeHits: inTree.length,
  });
};

/** @param {string} gitDirectory @param {TreeEntry} entry @returns {unknown} */
const manifestLicence = (gitDirectory, { object }) => {
  try {
    /** @type {unknown} */
    const manifest = JSON.parse(blobText(gitDirectory, object));
    return typeof manifest === "object" && manifest !== null
      ? Reflect.get(manifest, "license")
      : undefined;
  } catch {
    return;
  }
};

/**
 * @param {string} gitDirectory @param {TreeEntry | undefined} licence
 * @returns {ReadonlyArray<Finding>}
 */
const licenceFindings = (gitDirectory, licence) => {
  const text =
    licence === undefined ? "" : blobText(gitDirectory, licence.object);
  const mit =
    /^\s*MIT License\b/u.test(text) &&
    text.includes("Permission is hereby granted, free of charge");
  if (mit) return [];
  return [
    {
      fix: "put the MIT licence text in LICENSE",
      problem: licence === undefined ? "is missing" : "is not the MIT licence",
      where: "LICENSE",
    },
  ];
};

/**
 * Check 6: the MIT licence, and `"license": "MIT"` in every manifest.
 * @param {string} gitDirectory @param {ReadonlyArray<TreeEntry>} tree
 */
export const licenceCheck = (gitDirectory, tree) => {
  const licence = tree.find(({ path }) => path === "LICENSE");
  const manifests = tree.filter(({ path }) => manifestPath.test(path));
  const findings = [
    ...licenceFindings(gitDirectory, licence),
    ...manifests.flatMap((entry) => {
      const license = manifestLicence(gitDirectory, entry);
      if (license === "MIT") return [];
      return [
        {
          fix: 'set "license": "MIT"',
          problem: `has license ${JSON.stringify(license ?? "none")}`,
          where: entry.path,
        },
      ];
    }),
  ];
  return check("licence", findings, { manifests: manifests.length });
};

/** @param {unknown} entry @param {string} field */
const validField = (entry, field) => {
  const value =
    typeof entry === "object" && entry !== null
      ? Reflect.get(entry, field)
      : undefined;
  if (typeof value !== "string" || value.trim() === "") return false;
  return (
    field !== "date" ||
    (/^\d{4}-\d{2}-\d{2}$/u.test(value) && !Number.isNaN(Date.parse(value)))
  );
};

/** @param {string} file @returns {unknown} */
const readJson = (file) => {
  try {
    /** @type {unknown} */
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed;
  } catch {
    return;
  }
};

const confirmationFix = `record R1, R2, O1 and O2, each with by, date (YYYY-MM-DD) and note, in a JSON file outside the repository and pass --confirmations (${guide})`;

/** @param {object} parsed @returns {ReadonlyArray<Finding>} */
const entryFindings = (parsed) =>
  confirmationIds.flatMap((id) => {
    const fix = confirmationFix;
    const entry = Reflect.get(parsed, id);
    if (typeof entry !== "object" || entry === null) {
      return [{ fix, problem: "is missing", where: id }];
    }
    return ["by", "date", "note"]
      .filter((field) => !validField(entry, field))
      .map((field) => ({ fix, problem: `has no valid ${field}`, where: id }));
  });

/**
 * Check 7: the owner's confirmations, from a file outside the repository.
 * @param {string | undefined} file @param {ReadonlyArray<string>} roots
 */
export const confirmationCheck = (file, roots) => {
  const fix = confirmationFix;
  const where = "--confirmations";
  if (file === undefined || file === "") {
    return check("confirmations", [{ fix, problem: "names no file", where }], {
      missing: confirmationIds.length,
    });
  }
  if (insideRepository(file, roots)) {
    return check("confirmations", [
      {
        fix: "move the file outside the repository",
        problem: "the confirmations file sits in a repository",
        where,
      },
    ]);
  }
  const parsed = readJson(file);
  if (typeof parsed !== "object" || parsed === null) {
    return check("confirmations", [
      { fix, problem: "is not a readable JSON object", where },
    ]);
  }
  const findings = entryFindings(parsed);
  return check("confirmations", findings, {
    missing: new Set(findings.map((finding) => finding.where)).size,
  });
};
