import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";
import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";

import {
  baselines,
  checkShrinkOnly,
  dateMoves,
  growthOf,
  openSections,
} from "./shrink-only.mjs";

const fix =
  "fix the code instead; a baseline never grows (docs/contributing/development.mdx#baselines-never-grow)";

/** @param {string} path */
const covered = (path) => {
  const baseline = baselines.find((entry) => entry.path.endsWith(path));
  assert.ok(baseline, `${path} is covered`);
  return baseline;
};

const lintPolicy = covered("lint-policy-baseline.json");
const graph = covered("dependency-graph-baseline.json");
const reachable = covered("reachable-files-baseline.json");
const native = covered("native-gate-baselines.json");
const escapes = covered("type-escapes-baseline.json");
const exclusions = covered("ci-exclusions.json");

/**
 * One format: the base's document, one with an entry added, one with an
 * entry removed, and the message the added entry gives.
 * @typedef {Readonly<{ added: unknown; base: unknown; baseline: Readonly<{ path: string; upgrade?: string }>; message: string; name: string; removed: unknown }>} Format
 */

/** @type {ReadonlyArray<Format>} */
const formats = [
  {
    added: { findings: ["a: turns off strict", "b: turns off strict"] },
    base: { findings: ["a: turns off strict"] },
    baseline: lintPolicy,
    message: `${lintPolicy.path}: "findings › b: turns off strict" is new since the base; ${fix}`,
    name: "a list of findings",
    removed: { findings: [] },
  },
  {
    added: { effectBoundaries: { "maia-effect/raw-promise": { "a.ts": 3 } } },
    base: { effectBoundaries: { "maia-effect/raw-promise": { "a.ts": 2 } } },
    baseline: lintPolicy,
    message: `${lintPolicy.path}: "effectBoundaries › maia-effect/raw-promise › a.ts" grew from 2 to 3; ${fix}`,
    name: "a rule ledger's counts",
    removed: { effectBoundaries: { "maia-effect/raw-promise": { "a.ts": 1 } } },
  },
  {
    added: { unreachable: { "a.ts": "kept for a test", "b.ts": "new" } },
    base: { unreachable: { "a.ts": "kept for a test" } },
    baseline: reachable,
    message: `${reachable.path}: "unreachable › b.ts" is new since the base; ${fix}`,
    name: "a map of reasons",
    removed: { unreachable: {} },
  },
  {
    added: {
      cycles: {
        withTypes: [
          { "a.ts": ["static b.ts", "type c.ts"], "b.ts": ["static a.ts"] },
        ],
      },
    },
    base: {
      cycles: {
        withTypes: [{ "a.ts": ["static b.ts"], "b.ts": ["static a.ts"] }],
      },
    },
    baseline: graph,
    message: `${graph.path}: "cycles › withTypes › a.ts › type c.ts" is new since the base; ${fix}`,
    name: "dependency cycles",
    // A cycle that loses an edge may split in two; no edge is new.
    removed: {
      cycles: {
        withTypes: [{ "a.ts": ["static b.ts"] }, { "b.ts": ["static a.ts"] }],
      },
    },
  },
  {
    added: { files: { "a.ts": { "as unknown as": 1 } }, schemaVersion: 1 },
    base: { files: {}, schemaVersion: 1 },
    baseline: escapes,
    message: `${escapes.path}: "files › a.ts › as unknown as" is new since the base; ${fix}`,
    name: "type escape counts",
    removed: { files: {}, schemaVersion: 1 },
  },
  {
    added: {
      programs: {
        host: { blockers: 5, entry: "src/main.ts", scriptc: "0.5.2" },
      },
    },
    base: {
      programs: {
        host: { blockers: 4, entry: "src/main.ts", scriptc: "0.5.2" },
      },
    },
    baseline: native,
    message: `${native.path}: "programs › host › blockers" grew from 4 to 5; ${fix}`,
    name: "native program counts",
    removed: {
      programs: {
        host: { blockers: 3, entry: "src/main.ts", scriptc: "0.5.2" },
      },
    },
  },
];

formats.forEach(({ added, base, baseline, message, name, removed }) => {
  void test(`${name}: an added entry fails, naming the file, the entry and the fix`, () => {
    assert.deepEqual(growthOf(baseline, base, added), [message]);
  });

  void test(`${name}: a removed entry and an unchanged file pass`, () => {
    assert.deepEqual(growthOf(baseline, base, removed), []);
    assert.deepEqual(growthOf(baseline, base, base), []);
  });
});

/**
 * @param {string} kind
 * @param {string} message
 */
const cycleEntry = (kind, message) =>
  `${graph.path}: "cycles › ${kind} › ${message}" is new since the base; ${fix}`;

void test("a withTypes cycle edge matches by member and target: its kind may change", () => {
  const base = {
    cycles: {
      withTypes: [{ "a.ts": ["type b.ts"], "b.ts": ["lazy a.ts"] }],
    },
  };
  const flipped = {
    cycles: {
      withTypes: [{ "a.ts": ["static b.ts"], "b.ts": ["type a.ts"] }],
    },
  };
  assert.deepEqual(growthOf(graph, base, flipped), []);
  // A part's weaker import of the same file adds no edge beside the first.
  const both = {
    cycles: {
      withTypes: [
        { "a.ts": ["static b.ts", "type b.ts"], "b.ts": ["lazy a.ts"] },
      ],
    },
  };
  assert.deepEqual(growthOf(graph, base, both), []);
});

void test("a changed kind never hides a new withTypes target or member", () => {
  const base = {
    cycles: {
      withTypes: [{ "a.ts": ["type b.ts"], "b.ts": ["static a.ts"] }],
    },
  };
  const grown = {
    cycles: {
      withTypes: [
        {
          "a.ts": ["static b.ts", "type c.ts"],
          "b.ts": ["type a.ts"],
          "c.ts": ["static a.ts"],
        },
      ],
    },
  };
  assert.deepEqual(growthOf(graph, base, grown), [
    cycleEntry("withTypes", "a.ts › type c.ts"),
    cycleEntry("withTypes", "c.ts › static a.ts"),
  ]);
});

void test("a type import that turns static and closes a static cycle still fails, and so does a lazy one", () => {
  const lazy = [{ "x.ts": ["lazy y.ts"], "y.ts": ["static x.ts"] }];
  const base = {
    cycles: {
      static: [],
      withLazy: lazy,
      withTypes: [{ "a.ts": ["type b.ts"], "b.ts": ["static a.ts"] }],
    },
  };
  const closed = {
    cycles: {
      static: [{ "a.ts": ["static b.ts"], "b.ts": ["static a.ts"] }],
      withLazy: lazy,
      withTypes: [{ "a.ts": ["static b.ts"], "b.ts": ["static a.ts"] }],
    },
  };
  // The flip is free in withTypes; the static cycle it closes is the finding.
  assert.deepEqual(growthOf(graph, base, closed), [
    cycleEntry("static", "a.ts › static b.ts"),
    cycleEntry("static", "b.ts › static a.ts"),
  ]);
  // The lazy cycle keeps each kind: a lazy edge that turns static fails.
  const loaded = {
    cycles: {
      ...base.cycles,
      withLazy: [{ "x.ts": ["static y.ts"], "y.ts": ["static x.ts"] }],
    },
  };
  assert.deepEqual(growthOf(graph, base, loaded), [
    cycleEntry("withLazy", "x.ts › static y.ts"),
  ]);
});

void test("a test CI leaves out of the web E2E job is never added, and its cause may change", () => {
  const exclusions = covered("apps/web/config/ci-exclusions.json");
  const entry = { cause: "product", owner: "web app", why: "a reason" };
  const base = { "shell/a.spec.ts": { "a test": entry } };
  const added = { "shell/a.spec.ts": { "a test": entry, "b test": entry } };
  assert.deepEqual(
    growthOf(exclusions, base, added),
    ["cause", "owner", "why"].map(
      (field) =>
        `${exclusions.path}: "shell/a.spec.ts › b test › ${field}" is new since the base; ${fix}`,
    ),
  );
  const changed = {
    "shell/a.spec.ts": { "a test": { ...entry, cause: "seeded-order" } },
  };
  assert.deepEqual(growthOf(exclusions, base, changed), []);
  assert.deepEqual(growthOf(exclusions, base, { "shell/a.spec.ts": {} }), []);
});

void test("the schema version and a reason's text are not entries", () => {
  assert.deepEqual(
    growthOf(
      reachable,
      { schemaVersion: 1, unreachable: { "a.ts": "old reason" } },
      { schemaVersion: 2, unreachable: { "a.ts": "new reason" } },
    ),
    [],
  );
});

void test("the dependency graph's split allowance date is not an entry", () => {
  const cycles = {
    withTypes: [{ "a.ts": ["type b.ts"], "b.ts": ["type a.ts"] }],
  };
  assert.deepEqual(
    growthOf(
      graph,
      { cycles, pureSplitsJoinCyclesUntil: "2027-01-31" },
      { cycles, pureSplitsJoinCyclesUntil: "2027-01-15" },
    ),
    [],
  );
  assert.deepEqual(
    dateMoves(graph, {
      after: { cycles, pureSplitsJoinCyclesUntil: "2027-01-31" },
      before: { cycles },
      introducible: true,
    }),
    [],
  );
});

void test("split parts may grow only while the base's allowance date holds", () => {
  const base = { pureSplitsJoinCyclesUntil: "2027-01-31", splitParts: {} };
  assert.deepEqual(openSections(graph, base, "2027-01-31"), ["splitParts"]);
  assert.deepEqual(openSections(graph, base, "2027-02-01"), []);
  assert.deepEqual(openSections(graph, { splitParts: {} }, "2026-12-22"), []);
  assert.deepEqual(openSections(reachable, base, "2026-12-22"), []);
  assert.deepEqual(
    growthOf(graph, base, { ...base, splitParts: { "a/x.ts": "a.ts" } }),
    [
      `${graph.path}: "splitParts › a/x.ts › a.ts" is new since the base; ${fix}`,
    ],
  );
});

void test("the allowance date may stay, move earlier or go, never move later or come back", () => {
  const base = { pureSplitsJoinCyclesUntil: "2027-01-31", splitParts: {} };
  /** @param {unknown} after */
  const growth = (after) => growthOf(graph, base, after);
  assert.deepEqual(growth(base), []);
  assert.deepEqual(
    growth({ ...base, pureSplitsJoinCyclesUntil: "2027-01-15" }),
    [],
  );
  assert.deepEqual(growth({ splitParts: {} }), []);
  assert.deepEqual(
    growth({ ...base, pureSplitsJoinCyclesUntil: "2099-12-31" }),
    [
      `${graph.path}: "pureSplitsJoinCyclesUntil" moved from 2027-01-31 to 2099-12-31; ${fix}`,
    ],
  );
});

void test("without the base's check to read, a date the base lacks is new", () => {
  const base = { pureSplitsJoinCyclesUntil: "2027-01-31", splitParts: {} };
  const added = [
    `${graph.path}: "pureSplitsJoinCyclesUntil" is new since the base; ${fix}`,
  ];
  assert.deepEqual(growthOf(graph, { splitParts: {} }, base), added);
  assert.deepEqual(growthOf(graph, {}, base), added);
  assert.deepEqual(
    dateMoves(graph, { after: base, before: {}, introducible: true }),
    [],
  );
  assert.deepEqual(
    dateMoves(graph, { after: base, before: {}, introducible: false }),
    added,
  );
  assert.deepEqual(
    growthOf(graph, base, { ...base, pureSplitsJoinCyclesUntil: "2027-02-30" }),
    [
      `${graph.path}: "pureSplitsJoinCyclesUntil" moved from 2027-01-31 to 2027-02-30; ${fix}`,
    ],
  );
});

void test("a split part's original is part of its entry", () => {
  const base = { splitParts: { "a/x.ts": "a.ts" } };
  assert.deepEqual(
    growthOf(graph, base, { splitParts: { "a/x.ts": "a.tsx" } }),
    [
      `${graph.path}: "splitParts › a/x.ts › a.tsx" is new since the base; ${fix}`,
    ],
  );
  assert.deepEqual(
    growthOf(
      reachable,
      { unreachable: { "a.ts": "old" } },
      {
        unreachable: { "a.ts": "new" },
      },
    ),
    [],
  );
});

void test("an impossible base date opens nothing", () => {
  assert.deepEqual(
    openSections(
      graph,
      { pureSplitsJoinCyclesUntil: "2027-02-30", splitParts: {} },
      "2027-01-01",
    ),
    [],
  );
});

void test("a duplicate entry counts twice, so a second copy is growth", () => {
  assert.deepEqual(
    growthOf(lintPolicy, { findings: ["a"] }, { findings: ["a", "a"] }),
    [`${lintPolicy.path}: "findings › a" grew from 1 to 2; ${fix}`],
  );
});

/**
 * Runs `check` in a throwaway repository whose base commit holds `files`;
 * `write` changes a file in the working tree.
 * @param {Readonly<Record<string, unknown>>} files
 * @param {(root: string, write: (path: string, document: unknown) => void) => void} check
 */
const inRepository = (files, check) => {
  const root = mkdtempSync(join(tmpdir(), "maia-shrink-only-"));
  /** @param {string} path @param {unknown} document */
  const write = (path, document) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), JSON.stringify(document));
  };
  try {
    initializeFixtureRepository(root);
    Object.entries(files).forEach(([path, document]) => {
      write(path, document);
    });
    runIsolatedGit({ arguments: ["add", "--all"], cwd: root });
    runIsolatedGit({
      arguments: ["commit", "--quiet", "-m", "base"],
      cwd: root,
    });
    runIsolatedGit({ arguments: ["branch", "base"], cwd: root });
    check(root, write);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** A withTypes cycle of a.ts and b.ts, with the given edges out of a.ts. @param {ReadonlyArray<string>} edges */
const cycleOf = (...edges) => ({
  cycles: { withTypes: [{ "a.ts": edges, "b.ts": ["static a.ts"] }] },
});

void test("in a repository, a flipped withTypes kind passes and a new target fails", () => {
  inRepository({ [graph.path]: cycleOf("type b.ts") }, (root, write) => {
    write(graph.path, cycleOf("static b.ts"));
    assert.deepEqual(checkShrinkOnly(root, "base"), []);
    write(graph.path, cycleOf("static b.ts", "type c.ts"));
    assert.deepEqual(checkShrinkOnly(root, "base"), [
      cycleEntry("withTypes", "a.ts › type c.ts"),
    ]);
  });
});

const graphPath = graph.path;
const splitBase = {
  [graphPath]: {
    pureSplitsJoinCyclesUntil: "2027-01-31",
    splitParts: { "p/a/part.ts": "p/a.ts" },
  },
  "p/a/part.ts": { body: "the part split out of p/a.ts, unchanged by a move" },
  // The base's own check already names the date field.
  "scripts/quality/shrink/shrink-only.mjs": { pureSplitsJoinCyclesUntil: 1 },
};
const after = "2027-02-01";

void test("in a repository, split parts grow before the date and never after it", () => {
  inRepository(splitBase, (root, write) => {
    write(graphPath, {
      pureSplitsJoinCyclesUntil: "2027-01-31",
      splitParts: { "p/a/part.ts": "p/a.ts", "p/c/part.ts": "p/c.ts" },
    });
    assert.deepEqual(checkShrinkOnly(root, "base", "2027-01-15"), []);
    assert.deepEqual(checkShrinkOnly(root, "base", after), [
      `${graphPath}: "splitParts › p/c/part.ts › p/c.ts" is new since the base; ${fix}`,
    ]);
  });
});

void test("in a repository after the date, a part moved under its own original keeps its entry", () => {
  inRepository(splitBase, (root, write) => {
    runIsolatedGit({
      arguments: ["mv", "p/a/part.ts", "p/a/piece.ts"],
      cwd: root,
    });
    write(graphPath, {
      pureSplitsJoinCyclesUntil: "2027-01-31",
      splitParts: { "p/a/piece.ts": "p/a.ts" },
    });
    assert.deepEqual(checkShrinkOnly(root, "base", after), []);
  });
});

void test("in a repository after the date, a part moved or pointed at another original fails", () => {
  inRepository(splitBase, (root, write) => {
    mkdirSync(join(root, "p", "c"));
    runIsolatedGit({
      arguments: ["mv", "p/a/part.ts", "p/c/part.ts"],
      cwd: root,
    });
    write(graphPath, {
      pureSplitsJoinCyclesUntil: "2027-01-31",
      splitParts: { "p/c/part.ts": "p/c.ts" },
    });
    assert.deepEqual(checkShrinkOnly(root, "base", after), [
      `${graphPath}: "splitParts › p/c/part.ts › p/c.ts" is new since the base; ${fix}`,
    ]);
  });
  inRepository(splitBase, (root, write) => {
    write(graphPath, {
      pureSplitsJoinCyclesUntil: "2027-01-31",
      splitParts: { "p/a/part.ts": "p/a.tsx" },
    });
    assert.deepEqual(checkShrinkOnly(root, "base", after), [
      `${graphPath}: "splitParts › p/a/part.ts › p/a.tsx" is new since the base; ${fix}`,
    ]);
  });
});

void test("in a repository, the date comes back only while the base's check does not know it", () => {
  const dated = { pureSplitsJoinCyclesUntil: "2099-12-31", splitParts: {} };
  const reAdded = [
    `${graphPath}: "pureSplitsJoinCyclesUntil" is new since the base; ${fix}`,
  ];
  inRepository({ ...splitBase, [graphPath]: {} }, (root, write) => {
    write(graphPath, dated);
    assert.deepEqual(checkShrinkOnly(root, "base", "2026-12-22"), reAdded);
  });
  inRepository(
    { [graphPath]: {}, "scripts/quality/shrink/shrink-only.mjs": {} },
    (root, write) => {
      write(graphPath, dated);
      assert.deepEqual(checkShrinkOnly(root, "base", "2026-12-22"), []);
    },
  );
  inRepository({ [graphPath]: {} }, (root, write) => {
    write(graphPath, dated);
    assert.deepEqual(checkShrinkOnly(root, "base", "2026-12-22"), reAdded);
  });
});

const pin = "scripts/quality/native/package.json";
/** @param {string} version */
const pinned = (version) => ({ devDependencies: { scriptc: version } });
/** @param {number} blockers @param {string} [version] */
const host = (blockers, version = "0.5.2") => ({
  blockers,
  entry: "src/main.ts",
  scriptc: version,
});
const nativeBase = {
  acceptedBlockers: { "SC1-a": "reviewed" },
  programs: { host: host(4) },
};
const hostGrew = `${native.path}: "programs › host › blockers" grew from 4 to 5; ${fix}`;

void test("a scriptc version changed inside the baseline alone re-seeds nothing", () => {
  inRepository(
    { [native.path]: nativeBase, [pin]: pinned("0.5.2") },
    (root, write) => {
      write(native.path, {
        ...nativeBase,
        programs: { host: host(5, "0.5.3") },
      });
      assert.deepEqual(checkShrinkOnly(root, "base"), [hostGrew]);
    },
  );
});

void test("a program added with the same scriptc version keeps the others checked", () => {
  inRepository(
    { [native.path]: nativeBase, [pin]: pinned("0.5.2") },
    (root, write) => {
      write(native.path, {
        ...nativeBase,
        programs: { host: host(5), proxy: host(0) },
      });
      assert.deepEqual(checkShrinkOnly(root, "base"), [hostGrew]);
    },
  );
});

void test("reordered programs with mixed scriptc versions stay checked", () => {
  const mixed = { programs: { host: host(4), proxy: host(1, "0.5.1") } };
  inRepository(
    { [native.path]: mixed, [pin]: pinned("0.5.2") },
    (root, write) => {
      // Built from entries, so the keys keep this order.
      const programs = Object.fromEntries([
        ["proxy", host(1, "0.5.1")],
        ["host", host(5)],
      ]);
      write(native.path, { programs });
      assert.deepEqual(checkShrinkOnly(root, "base"), [hostGrew]);
    },
  );
});

void test("a scriptc bump in its pin re-seeds the program counts, never the accepted blockers", () => {
  inRepository(
    { [native.path]: nativeBase, [pin]: pinned("0.5.2") },
    (root, write) => {
      write(pin, pinned("0.6.0"));
      write(native.path, {
        ...nativeBase,
        programs: { host: host(6, "0.6.0") },
      });
      assert.deepEqual(checkShrinkOnly(root, "base"), []);
      write(native.path, {
        acceptedBlockers: { "SC1-a": "reviewed", "SC2-b": "new" },
        programs: { host: host(6, "0.6.0") },
      });
      assert.deepEqual(checkShrinkOnly(root, "base"), [
        `${native.path}: "acceptedBlockers › SC2-b" is new since the base; ${fix}`,
      ]);
    },
  );
});

const formerPin = native.reseed?.formerPin ?? "";

void test("a pin moved with the same scriptc version re-seeds nothing", () => {
  assert.notEqual(formerPin, "");
  inRepository(
    { [formerPin]: pinned("0.5.2"), [native.path]: nativeBase },
    (root, write) => {
      rmSync(join(root, formerPin));
      write(pin, pinned("0.5.2"));
      assert.deepEqual(checkShrinkOnly(root, "base"), []);
      write(native.path, { ...nativeBase, programs: { host: host(5) } });
      assert.deepEqual(checkShrinkOnly(root, "base"), [hostGrew]);
    },
  );
});

void test("a pin moved with a new scriptc version re-seeds the program counts, never the accepted blockers", () => {
  inRepository(
    { [formerPin]: pinned("0.5.2"), [native.path]: nativeBase },
    (root, write) => {
      rmSync(join(root, formerPin));
      write(pin, pinned("0.6.0"));
      write(native.path, {
        ...nativeBase,
        programs: { host: host(6, "0.6.0") },
      });
      assert.deepEqual(checkShrinkOnly(root, "base"), []);
      write(native.path, {
        acceptedBlockers: { "SC1-a": "reviewed", "SC2-b": "new" },
        programs: { host: host(6, "0.6.0") },
      });
      assert.deepEqual(checkShrinkOnly(root, "base"), [
        `${native.path}: "acceptedBlockers › SC2-b" is new since the base; ${fix}`,
      ]);
    },
  );
});

void test("a pin missing on either side re-seeds nothing", () => {
  inRepository({ [native.path]: nativeBase }, (root, write) => {
    write(pin, pinned("0.6.0"));
    write(native.path, { ...nativeBase, programs: { host: host(5, "0.6.0") } });
    assert.deepEqual(checkShrinkOnly(root, "base"), [hostGrew]);
  });
  inRepository(
    { [native.path]: nativeBase, [pin]: pinned("0.5.2") },
    (root, write) => {
      rmSync(join(root, pin));
      write(native.path, { ...nativeBase, programs: { host: host(5) } });
      assert.deepEqual(checkShrinkOnly(root, "base"), [hostGrew]);
    },
  );
});

void test("run directly in CI without its base, the check fails closed", () => {
  const result = spawnSync(
    process.execPath,
    [join(repositoryRoot, "scripts/quality/shrink/shrink-only.mjs")],
    {
      cwd: repositoryRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        ["GITHUB_ACTIONS"]: "true",
        ["KNOWN_FAILURES_BASE"]: "0".repeat(40),
      },
    },
  );
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /is not in this clone, so the baselines, the folder sizes and the code file sizes cannot be compared with it\. Fetch it\./u,
  );
});

void test("the check reads each baseline at the merge base and the file in the tree", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-shrink-only-"));
  /** @param {string} path @param {unknown} document */
  const write = (path, document) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), JSON.stringify(document));
  };
  try {
    initializeFixtureRepository(root);
    write(reachable.path, { unreachable: { "a.ts": "kept" } });
    runIsolatedGit({ arguments: ["add", "--all"], cwd: root });
    runIsolatedGit({
      arguments: ["commit", "--quiet", "-m", "base"],
      cwd: root,
    });
    runIsolatedGit({ arguments: ["branch", "base"], cwd: root });
    assert.deepEqual(checkShrinkOnly(root, "base"), []);
    write(reachable.path, { unreachable: { "a.ts": "kept", "b.ts": "new" } });
    assert.deepEqual(checkShrinkOnly(root, "base"), [
      `${reachable.path}: "unreachable › b.ts" is new since the base; ${fix}`,
    ]);
    // A baseline the base lacks is new, and passes.
    write(native.path, { acceptedBlockers: { "SC1-a": "reviewed" } });
    assert.equal(checkShrinkOnly(root, "base").length, 1);
    assert.deepEqual(checkShrinkOnly(root, "missing"), [
      "Shrink-only baselines: no merge base with missing; fetch it",
    ]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

/**
 * A fixture repository on the branch `base`: its lint baseline holds
 * `base`, and its rule sources name `defined`; without `defined` the base
 * has no rule sources. Returns the root, a writer for the tree's baseline
 * and one for the tree's rule sources.
 * @param {unknown} base @param {ReadonlyArray<string>} [defined]
 */
const lintFixture = (base, defined) => {
  const root = mkdtempSync(join(tmpdir(), "maia-shrink-only-"));
  /** @param {string} path @param {string} text */
  const put = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  /** @param {unknown} document */
  const write = (document) => {
    put(lintPolicy.path, JSON.stringify(document));
  };
  /** @param {ReadonlyArray<string>} names */
  const define = (names) => {
    put(
      "scripts/eslint/rules.mjs",
      `export const names = ${JSON.stringify(names)};\n`,
    );
  };
  initializeFixtureRepository(root);
  write(base);
  if (defined !== undefined) define(defined);
  runIsolatedGit({ arguments: ["add", "--all"], cwd: root });
  runIsolatedGit({ arguments: ["commit", "--quiet", "-m", "base"], cwd: root });
  runIsolatedGit({ arguments: ["branch", "base"], cwd: root });
  return { define, root, write };
};

const kept = { "maia-effect/kept": { "a.ts": 1 } };
const seeded = { ...kept, "maia-effect/fresh": { "b.ts": 2 } };

void test("a lint rule the base neither lists nor defines seeds its first counts", () => {
  // The base names `fresh-later`, a longer name: a match needs the whole name.
  const { define, root, write } = lintFixture(
    { effectBoundaries: kept, schemaVersion: 1 },
    ["kept", "fresh-later"],
  );
  try {
    // The change defines its rules beside their first counts: the base,
    // not the tree, decides what is new.
    define(["kept", "fresh", "fresh-too"]);
    write({
      effectBoundaries: seeded,
      schemaVersion: 1,
      testQuality: { "maia-test/fresh-too": { "c.test.ts": 1 } },
    });
    assert.deepEqual(checkShrinkOnly(root, "base"), []);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

/** @param {string} entry */
const lintEntry = (entry) =>
  `${lintPolicy.path}: "effectBoundaries › ${entry}"`;

/**
 * The mistake class this guard holds: a new lint rule cannot land with a
 * legacy baseline, so a seed opens nothing beyond a rule the base lacks.
 * Each case is the tree's rules and the findings it must give.
 * @type {ReadonlyArray<readonly [string, Record<string, unknown>, ReadonlyArray<string>]>}
 */
const plantedGrowth = [
  [
    "a rule the base already has, with a raised count",
    { ...seeded, "maia-effect/kept": { "a.ts": 2 } },
    [`${lintEntry("maia-effect/kept › a.ts")} grew from 1 to 2; ${fix}`],
  ],
  [
    "an existing rule with a new file",
    { ...seeded, "maia-effect/kept": { "a.ts": 1, "d.ts": 1 } },
    [`${lintEntry("maia-effect/kept › d.ts")} is new since the base; ${fix}`],
  ],
  [
    "a seed for a rule the base defines with no entry",
    { ...seeded, "maia-effect/clean": { "e.ts": 1 } },
    [`${lintEntry("maia-effect/clean › e.ts")} is new since the base; ${fix}`],
  ],
  [
    "a raised count for a rule the base lists but its sources no longer name",
    { ...seeded, "maia-effect/retired": { "g.ts": 2 } },
    [`${lintEntry("maia-effect/retired › g.ts")} grew from 1 to 2; ${fix}`],
  ],
  [
    "a second seed for a new rule once its first has landed",
    { ...kept, "maia-effect/fresh": { "b.ts": 3, "f.ts": 1 } },
    [
      `${lintEntry("maia-effect/fresh › b.ts")} grew from 2 to 3; ${fix}`,
      `${lintEntry("maia-effect/fresh › f.ts")} is new since the base; ${fix}`,
    ],
  ],
];

void test("a seed opens nothing else: every other baseline growth still fails", () => {
  // The base defines `clean` and lists no entry for it: its code was clean.
  // It lists `retired`, a rule its sources no longer name.
  const { root, write } = lintFixture(
    {
      effectBoundaries: { ...seeded, "maia-effect/retired": { "g.ts": 1 } },
      schemaVersion: 1,
    },
    ["kept", "clean", "fresh"],
  );
  try {
    plantedGrowth.forEach(([mistake, rules, expected]) => {
      write({
        effectBoundaries: { "maia-effect/retired": { "g.ts": 1 }, ...rules },
        schemaVersion: 1,
      });
      assert.deepEqual(checkShrinkOnly(root, "base"), expected, mistake);
    });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("a section or document that is no object stays whole, failing as it did before seeds", () => {
  const base = { effectBoundaries: kept, schemaVersion: 1 };
  const { root, write } = lintFixture(base, ["kept"]);
  try {
    [
      { effectBoundaries: ["injected"], schemaVersion: 1 },
      { effectBoundaries: "injected", schemaVersion: 1 },
      ["injected-root"],
    ].forEach((tree) => {
      write(tree);
      const findings = checkShrinkOnly(root, "base");
      assert.notDeepEqual(findings, [], JSON.stringify(tree));
      assert.deepEqual(findings, growthOf(lintPolicy, base, tree));
    });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

/**
 * Runs `check` with a `git` first on PATH that fails `git <command>` by
 * running `statement` in its shell, and runs every other command.
 * @template T
 * @param {string} root
 * @param {Readonly<{ command: string; statement: string }>} failure
 * @param {() => T} check
 * @returns {T}
 */
const withFailingGit = (root, { command, statement }, check) => {
  const real = spawnSync("sh", ["-c", "command -v git"], {
    encoding: "utf8",
  }).stdout.trim();
  const shims = join(root, ".shims");
  mkdirSync(shims);
  writeFileSync(
    join(shims, "git"),
    `#!/bin/sh\n[ "$1" = ${command} ] && { ${statement}; }\nexec ${real} "$@"\n`,
    { mode: 0o755 },
  );
  const path = process.env.PATH;
  process.env.PATH = `${shims}:${String(path)}`;
  try {
    return check();
  } finally {
    process.env.PATH = path;
    rmSync(shims, { force: true, recursive: true });
  }
};

const grown = {
  effectBoundaries: { ...kept, "maia-effect/clean": { "e.ts": 1 } },
  schemaVersion: 1,
};
const grownFindings = [
  `${lintEntry("maia-effect/clean › e.ts")} is new since the base; ${fix}`,
];

void test("a seed fails closed when git cannot search the base's rule sources", () => {
  const { root, write } = lintFixture(
    { effectBoundaries: kept, schemaVersion: 1 },
    ["kept", "clean"],
  );
  try {
    write(grown);
    assert.deepEqual(checkShrinkOnly(root, "base"), grownFindings);
    ["grep", "cat-file"].forEach((command) => {
      ["exit 128", "kill -TERM $$"].forEach((statement) => {
        assert.deepEqual(
          withFailingGit(root, { command, statement }, () =>
            checkShrinkOnly(root, "base"),
          ),
          grownFindings,
          `git ${command}: ${statement}`,
        );
      });
    });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("a base without rule sources defines every rule, so nothing seeds", () => {
  const { root, write } = lintFixture({
    effectBoundaries: kept,
    schemaVersion: 1,
  });
  try {
    write(grown);
    assert.deepEqual(checkShrinkOnly(root, "base"), grownFindings);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

const from = "services/node/src/old/moved.ts";
const to = "services/node/src/new/moved.ts";
const peer = "services/node/src/peer.ts";
const source = Array.from(
  { length: 20 },
  (_, line) => `export const line${String(line)} = ${String(line)};`,
).join("\n");

/**
 * Every covered baseline with entries on `path`: a finding, a rule
 * ledger's count, a cycle, an unreachable file and type escapes.
 * @param {string} path
 * @param {Readonly<{ escapes?: number; extra?: string; ruleCount?: number }>} [change]
 * @returns {Readonly<Record<string, unknown>>}
 */
const entriesOn = (
  path,
  { escapes: casts = 2, extra, ruleCount = 1 } = {},
) => ({
  [escapes.path]: { files: { [path]: { "as unknown as": casts } } },
  [graph.path]: {
    cycles: {
      withTypes: [{ [path]: [`static ${peer}`], [peer]: [`static ${path}`] }],
    },
  },
  [lintPolicy.path]: {
    effectBoundaries: { "maia-effect/kept": { [path]: ruleCount } },
    findings: [`${path}: inline ESLint configuration comments are forbidden`],
    schemaVersion: 1,
  },
  [reachable.path]: {
    unreachable: Object.fromEntries(
      [path, extra]
        .filter((item) => item !== undefined)
        .map((item) => [item, "kept"]),
    ),
  },
});

/**
 * Runs `check` in a repository whose base holds `from` and the entries on
 * it; the tree has `from` moved to `to` by `move` and committed.
 * @param {(root: string) => void} move
 * @param {(root: string, write: (path: string, document: unknown) => void) => void} check
 */
const afterMove = (move, check) => {
  inRepository({ ...entriesOn(from), [from]: source }, (root, write) => {
    move(root);
    runIsolatedGit({ arguments: ["add", "--all"], cwd: root });
    runIsolatedGit({
      arguments: ["commit", "--quiet", "-m", "move"],
      cwd: root,
    });
    check(root, write);
  });
};

/** @param {string} root */
const renamed = (root) => {
  mkdirSync(dirname(join(root, to)), { recursive: true });
  runIsolatedGit({ arguments: ["mv", from, to], cwd: root });
};

/** @param {(path: string, document: unknown) => void} write @param {Readonly<Record<string, unknown>>} documents */
const writeAll = (write, documents) => {
  Object.entries(documents).forEach(([path, document]) => {
    write(path, document);
  });
};

void test("a renamed file carries its entries to its new path", () => {
  afterMove(renamed, (root, write) => {
    writeAll(write, entriesOn(to));
    assert.deepEqual(checkShrinkOnly(root, "base"), []);
  });
});

void test("a rename carries only its own entries: a new one beside it still fails", () => {
  afterMove(renamed, (root, write) => {
    const added = "services/node/src/new/added.ts";
    writeAll(write, entriesOn(to, { extra: added }));
    assert.deepEqual(checkShrinkOnly(root, "base"), [
      `${reachable.path}: "unreachable › ${added}" is new since the base; ${fix}`,
    ]);
  });
});

void test("a rename keeps no entry at its old path", () => {
  afterMove(renamed, (root, write) => {
    writeAll(write, entriesOn(to, { extra: from }));
    assert.deepEqual(checkShrinkOnly(root, "base"), [
      `${reachable.path}: "unreachable › ${from}" is new since the base; ${fix}`,
    ]);
  });
});

void test("a count that grows across a rename fails, per file and per rule", () => {
  afterMove(renamed, (root, write) => {
    writeAll(write, entriesOn(to, { escapes: 3, ruleCount: 2 }));
    assert.deepEqual(checkShrinkOnly(root, "base"), [
      `${lintPolicy.path}: "effectBoundaries › maia-effect/kept › ${to}" grew from 1 to 2; ${fix}`,
      `${escapes.path}: "files › ${to} › as unknown as" grew from 2 to 3; ${fix}`,
    ]);
  });
});

const addedAtTo = [
  `${lintPolicy.path}: "effectBoundaries › maia-effect/kept › ${to}" is new since the base; ${fix}`,
  `${lintPolicy.path}: "findings › ${to}: inline ESLint configuration comments are forbidden" is new since the base; ${fix}`,
  `${graph.path}: "cycles › withTypes › ${to} › static ${peer}" is new since the base; ${fix}`,
  `${graph.path}: "cycles › withTypes › ${peer} › static ${to}" is new since the base; ${fix}`,
  `${reachable.path}: "unreachable › ${to}" is new since the base; ${fix}`,
  `${escapes.path}: "files › ${to} › as unknown as" is new since the base; ${fix}`,
];

void test("a copy carries no entries: the old file keeps them", () => {
  afterMove(
    (root) => {
      mkdirSync(dirname(join(root, to)), { recursive: true });
      writeFileSync(join(root, to), source);
    },
    (root, write) => {
      writeAll(write, entriesOn(to));
      assert.deepEqual(checkShrinkOnly(root, "base"), addedAtTo);
    },
  );
});

void test("a file deleted and added again unlike the old carries no entries", () => {
  afterMove(
    (root) => {
      rmSync(join(root, from));
      mkdirSync(dirname(join(root, to)), { recursive: true });
      writeFileSync(join(root, to), "export const other = true;\n");
    },
    (root, write) => {
      writeAll(write, entriesOn(to));
      assert.deepEqual(checkShrinkOnly(root, "base"), addedAtTo);
    },
  );
});

void test("a rename fails closed when git cannot list it", () => {
  afterMove(renamed, (root, write) => {
    writeAll(write, entriesOn(to));
    ["exit 128", "kill -TERM $$"].forEach((statement) => {
      // Six moved entries count as new, and the folder check fails closed.
      assert.equal(
        withFailingGit(root, { command: "diff", statement }, () =>
          checkShrinkOnly(root, "base"),
        ).length,
        7,
        statement,
      );
    });
  });
});

const specFrom = "apps/web/e2e/shell/old.spec.ts";
const specTo = "apps/web/e2e/shell/group/old.spec.ts";
const keyFrom = "shell/old.spec.ts";
const keyTo = "shell/group/old.spec.ts";

/**
 * The exclusions file with one spec's entry; its keys are relative to the
 * e2e folder.
 * @param {string} key
 * @returns {Readonly<Record<string, unknown>>}
 */
const excluding = (key) => ({
  [key]: {
    "a test that fails": {
      cause: "product",
      owner: "web app",
      projects: ["desktop"],
      why: "a reason",
    },
  },
});

/** The findings for a spec key that is new since the base. @param {string} key */
const newKey = (key) =>
  ["cause", "owner", "projects › desktop", "why"].map(
    (part) =>
      `${exclusions.path}: "${key} › a test that fails › ${part}" is new since the base; ${fix}`,
  );

/**
 * Runs `check` in a repository whose base holds the spec at `old` and its
 * exclusion; the tree has the spec moved to `moved` and committed.
 * @param {string} old @param {string} moved
 * @param {(root: string, write: (path: string, document: unknown) => void) => void} check
 */
const afterSpecMove = (old, moved, check) => {
  const files = { [exclusions.path]: excluding(keyFrom), [old]: source };
  inRepository(files, (root, write) => {
    mkdirSync(dirname(join(root, moved)), { recursive: true });
    runIsolatedGit({ arguments: ["mv", old, moved], cwd: root });
    runIsolatedGit({ arguments: ["add", "--all"], cwd: root });
    runIsolatedGit({
      arguments: ["commit", "--quiet", "-m", "move"],
      cwd: root,
    });
    check(root, write);
  });
};

void test("an exclusion keyed from the e2e folder follows its spec's rename", () => {
  afterSpecMove(specFrom, specTo, (root, write) => {
    write(exclusions.path, excluding(keyTo));
    assert.deepEqual(checkShrinkOnly(root, "base"), []);
  });
});

void test("a renamed spec keeps no exclusion at its old key", () => {
  afterSpecMove(specFrom, specTo, (root, write) => {
    write(exclusions.path, excluding(keyFrom));
    assert.deepEqual(checkShrinkOnly(root, "base"), newKey(keyFrom));
  });
});

void test("a renamed spec's exclusion carries only itself: a new key beside it fails", () => {
  afterSpecMove(specFrom, specTo, (root, write) => {
    const added = "shell/group/added.spec.ts";
    write(exclusions.path, { ...excluding(keyTo), ...excluding(added) });
    assert.deepEqual(checkShrinkOnly(root, "base"), newKey(added));
  });
});

void test("a rename outside the e2e folder carries no exclusion", () => {
  const outside = "apps/other/shell/old.spec.ts";
  const moved = "apps/other/shell/group/old.spec.ts";
  afterSpecMove(outside, moved, (root, write) => {
    write(exclusions.path, excluding(keyTo));
    assert.deepEqual(checkShrinkOnly(root, "base"), newKey(keyTo));
  });
});
