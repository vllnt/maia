import assert from "node:assert/strict";
import test from "node:test";

import {
  assignShards,
  defaultWeight,
  fileTimeSums,
  slowFileWeights,
} from "./test-shards.mjs";

/** Seconds by path. @param {ReadonlyArray<readonly [string, number]>} entries @returns {Record<string, number>} */
const weightsOf = (entries) => Object.fromEntries(entries);

/** The same order on every run: a small linear congruential generator. @param {number} seed */
const generator = (seed) => {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
};

/** @template T @param {ReadonlyArray<T>} items @param {number} seed @returns {Array<T>} */
const shuffled = (items, seed) => {
  const next = generator(seed);
  return items
    .map((item) => ({ item, key: next() }))
    .sort((a, b) => a.key - b.key)
    .map(({ item }) => item);
};

/** @param {ReadonlyArray<string>} files @param {Readonly<Record<string, number>>} weights @param {number} count */
const assertPartition = (files, weights, count) => {
  const shards = assignShards(files, weights, count);
  assert.equal(shards.length, count);
  assert.deepEqual(shards.flat().sort(), [...new Set(files)].sort());
};

const paths = Array.from(
  { length: 60 },
  (_, index) => `src/area-${String(index % 7)}/file-${String(index)}.test.ts`,
);
const weights = weightsOf(
  paths
    .filter((_, index) => index % 3 !== 0)
    .map((path, index) => [path, (index % 11) + 2.5 + index / 10]),
);

void test("every file lands in exactly one shard", () => {
  [1, 2, 3, 5].forEach((count) => {
    assertPartition(paths, weights, count);
    assertPartition(paths, {}, count);
    assertPartition([], weights, count);
  });
  assertPartition(["a.test.ts"], weightsOf([["a.test.ts", 9]]), 3);
  assertPartition(["a.test.ts", "b.test.ts", "a.test.ts"], {}, 2);
});

void test("a weight for a file that is gone changes nothing", () => {
  const listed = paths.slice(0, 20);
  const withGone = weightsOf([
    ...Object.entries(weights),
    ["src/deleted.test.ts", 500],
  ]);
  const shards = assignShards(listed, withGone, 3);
  assert.deepEqual(shards, assignShards(listed, weights, 3));
  assert.ok(!shards.flat().includes("src/deleted.test.ts"));
});

void test("the heaviest file goes first into the lightest shard", () => {
  assert.deepEqual(
    assignShards(
      ["a", "b", "c", "d", "e"],
      { a: 5, b: 4, c: 3, d: 3, e: 2 },
      2,
    ),
    [
      ["a", "d"],
      ["b", "c", "e"],
    ],
  );
});

void test("each shard lists its files by path, not in the order they were placed", () => {
  assert.deepEqual(assignShards(["a", "b", "c"], { a: 1, b: 2, c: 3 }, 1), [
    ["a", "b", "c"],
  ]);
});

void test("equal weights break the tie by path, then by the lowest shard", () => {
  assert.deepEqual(assignShards(["d", "b", "c", "a"], {}, 2), [
    ["a", "c"],
    ["b", "d"],
  ]);
  assert.deepEqual(assignShards(["z", "y"], { y: 1, z: 1 }, 3), [
    ["y"],
    ["z"],
    [],
  ]);
});

void test("a file with no weight takes the default weight", () => {
  assert.deepEqual(
    assignShards(["big", "u1", "u2", "u3"], { big: 2 * defaultWeight }, 2),
    [
      ["big", "u3"],
      ["u1", "u2"],
    ],
  );
});

void test("paths compare by code unit, not by locale", () => {
  assert.deepEqual(assignShards(["a", "B", "_", "é"], {}, 1), [
    ["B", "_", "a", "é"],
  ]);
});

void test("the split does not depend on input order or weight key order", () => {
  const expected = assignShards(paths, weights, 3);
  [1, 2, 3, 4, 5].forEach((seed) => {
    const reordered = weightsOf(shuffled(Object.entries(weights), seed));
    assert.deepEqual(
      assignShards(shuffled(paths, seed + 100), reordered, 3),
      expected,
    );
  });
});

void test("a weight under 0 s or not a number is refused, for a listed file only", () => {
  [-1, Number.NaN, Number.POSITIVE_INFINITY, "5"].forEach((bad) => {
    assert.throws(
      () =>
        assignShards(
          ["a"],
          /** @type {Record<string, number>} */ ({ a: bad }),
          2,
        ),
      { message: /a must be 0 s or more/u, name: "TypeError" },
    );
  });
  assert.deepEqual(assignShards(["b"], { a: -1 }, 2), [["b"], []]);
});

void test("a path that names a prototype member is a plain path", () => {
  const poisoned = /** @type {Record<string, number>} */ (
    JSON.parse('{ "__proto__": 9, "constructor": 9 }')
  );
  assertPartition(["__proto__", "constructor", "toString", "a"], poisoned, 2);
});

/** A job log: a byte order mark (U+FEFF), then each line behind a timestamp. @param {ReadonlyArray<string>} lines */
const report = (lines) =>
  `${String.fromCodePoint(65_279)}2026-11-24T19:24:23.4023463Z Current runner version\n${lines
    .map((line) => `2026-11-24T19:28:46.2765069Z  ${line}`)
    .join("\r\n")}\n`;

const first = report([
  "✓ src/slow.test.ts (38 tests) 4000ms",
  "✓ src/quick.test.ts (3 tests) 1999ms",
  "✓ src/edge.test.ts (3 tests | 1 skipped) 2000ms",
  "↓ src/skipped.test.ts (6 tests | 6 skipped)",
  "❯ src/failed.test.mjs (5 tests | 1 failed) 12345ms",
  "   × src/slow.test.ts > a case 12ms",
  "Test Files  219 passed | 4 skipped (223)",
]);
const second =
  "✓ src/slow.test.ts (38 tests) 5000ms\n✓ src/other.spec.tsx (1 test) 2301ms";

void test("slow files and their mean time come from reporter lines, sorted by path", () => {
  const expected = weightsOf([
    ["src/failed.test.mjs", 12.3],
    ["src/other.spec.tsx", 2.3],
    ["src/slow.test.ts", 4.5],
  ]);
  assert.deepEqual(slowFileWeights([first, second]), expected);
  assert.deepEqual(
    Object.keys(slowFileWeights([second, first])),
    Object.keys(expected),
  );
  assert.deepEqual(slowFileWeights(["no report line here"]), {});
});

void test("a log saved with its colour codes reads like one saved without", () => {
  const escape = String.fromCodePoint(27);
  const coloured = [
    `2026-11-24T21:33:12.1Z  ${escape}[32m✓${escape}[39m src/slow.test.ts ${escape}[2m(${escape}[22m${escape}[2m38 tests${escape}[22m${escape}[2m)${escape}[22m${escape}[33m 4000${escape}[2mms${escape}[22m${escape}[39m`,
    `2026-11-24T21:33:13.2Z  ${escape}[32m✓${escape}[39m src/quick.test.ts ${escape}[2m(${escape}[22m${escape}[2m3 tests${escape}[22m${escape}[2m)${escape}[22m${escape}[32m 150${escape}[2mms${escape}[22m${escape}[39m`,
  ].join("\r\n");
  assert.deepEqual(
    slowFileWeights([coloured]),
    weightsOf([["src/slow.test.ts", 4]]),
  );
});

void test("a file at the threshold takes the default, and a lower threshold lists more", () => {
  assert.deepEqual(
    slowFileWeights([first], 1),
    weightsOf([
      ["src/edge.test.ts", 2],
      ["src/failed.test.mjs", 12.3],
      ["src/quick.test.ts", 2],
      ["src/slow.test.ts", 4],
    ]),
  );
  assert.ok(!("src/edge.test.ts" in slowFileWeights([first])));
});

/** A shard log whose report lines hold these files' times. @param {ReadonlyArray<readonly [string, number]>} files seconds by path */
const shardLog = (files) =>
  [
    ...files.map(
      ([file, seconds]) => `✓ ${file} (2 tests) ${String(seconds * 1000)}ms`,
    ),
    "↓ src/skipped.test.ts (6 tests | 6 skipped)",
    "   × src/a.test.ts > a case 99000ms",
    "Test Files  2 passed | 1 skipped (3)",
  ].join("\n");

const shardWeights = weightsOf([
  ["src/a.test.ts", 200],
  ["src/b.test.ts", 100],
  ["src/c.test.ts", 200],
  ["src/d.test.ts", 100],
]);

void test("a shard more than a minute of file time over another is unbalanced", () => {
  // A new 61 s file the weights do not list lands in the second shard.
  const logs = [
    shardLog([
      ["src/a.test.ts", 200],
      ["src/b.test.ts", 100],
    ]),
    shardLog([
      ["src/c.test.ts", 200],
      ["src/d.test.ts", 100],
      ["src/new.test.ts", 61],
    ]),
  ];
  assert.deepEqual(fileTimeSums(logs, shardWeights), {
    sums: [300, 361],
    unbalanced: true,
  });
});

void test("shards a minute apart or less are balanced, and the limit can change", () => {
  const logs = [
    shardLog([
      ["src/a.test.ts", 200],
      ["src/b.test.ts", 100],
    ]),
    shardLog([
      ["src/c.test.ts", 200],
      ["src/d.test.ts", 100],
      ["src/new.test.ts", 60],
    ]),
  ];
  assert.deepEqual(fileTimeSums(logs, shardWeights), {
    sums: [300, 360],
    unbalanced: false,
  });
  assert.equal(fileTimeSums(logs, shardWeights, 59).unbalanced, true);
});

void test("a slower runner is no imbalance: its shard counts at the weights' speed", () => {
  // The second runner took 30% longer for every file, 90 s more in all.
  const logs = [
    shardLog([
      ["src/a.test.ts", 200],
      ["src/b.test.ts", 100],
    ]),
    shardLog([
      ["src/c.test.ts", 260],
      ["src/d.test.ts", 130],
      ["src/e.test.ts", 1.3],
    ]),
  ];
  assert.deepEqual(fileTimeSums(logs, shardWeights), {
    sums: [300, 301],
    unbalanced: false,
  });
});

void test("file time sums read colour codes and case lines as the weights do", () => {
  const escape = String.fromCodePoint(27);
  const coloured = `${escape}[32m✓${escape}[39m src/a.test.ts ${escape}[2m(3 tests)${escape}[22m${escape}[33m 4000${escape}[2mms${escape}[22m${escape}[39m`;
  assert.deepEqual(
    fileTimeSums([coloured, shardLog([["src/a.test.ts", 4]])], {}),
    { sums: [4, 4], unbalanced: false },
  );
});
