import assert from "node:assert/strict";
import test from "node:test";

import { parsePlan, planMoves } from "./plan.mjs";

const files = [
  "services/node/src/pairing/store.ts",
  "services/node/src/pairing/pairing-store.ts",
  "services/node/src/pairing/index.ts",
  "services/node/src/session/run.ts",
];

const folderAndRename = [
  { from: "services/node/src/pairing", to: "services/node/src/nodes/pairing" },
  {
    from: "services/node/src/pairing/pairing-store.ts",
    to: "services/node/src/nodes/pairing/records.ts",
  },
];

void test("a folder entry moves every file under it, and a file entry inside it renames that file", () => {
  const { errors, map } = planMoves({ moves: folderAndRename }, files);
  assert.deepEqual(errors, []);
  assert.deepEqual(
    [...map],
    [
      [
        "services/node/src/pairing/store.ts",
        "services/node/src/nodes/pairing/store.ts",
      ],
      [
        "services/node/src/pairing/pairing-store.ts",
        "services/node/src/nodes/pairing/records.ts",
      ],
      [
        "services/node/src/pairing/index.ts",
        "services/node/src/nodes/pairing/index.ts",
      ],
    ],
  );
});

void test("a folder name matches whole segments only", () => {
  const { map } = planMoves(
    { moves: [{ from: "services/node/src/pair", to: "services/node/src/x" }] },
    ["services/node/src/pair/a.ts", "services/node/src/pairing/b.ts"],
  );
  assert.deepEqual([...map.keys()], ["services/node/src/pair/a.ts"]);
});

void test("a plan that names nothing, overwrites a staying file or merges two files is refused", () => {
  const { errors } = planMoves(
    {
      moves: [
        { from: "services/node/src/gone", to: "services/node/src/x" },
        {
          from: "services/node/src/pairing/store.ts",
          to: "services/node/src/session/run.ts",
        },
        {
          from: "services/node/src/pairing/index.ts",
          to: "services/node/src/one.ts",
        },
        {
          from: "services/node/src/pairing/pairing-store.ts",
          to: "services/node/src/one.ts",
        },
      ],
    },
    files,
  );
  assert.deepEqual(errors, [
    '"services/node/src/gone" names no tracked file or folder',
    "services/node/src/pairing/store.ts would overwrite services/node/src/session/run.ts, which stays",
    "services/node/src/pairing/pairing-store.ts and services/node/src/pairing/index.ts would both move to services/node/src/one.ts",
  ]);
});

void test("a plan file is a list of from and to paths, with an optional test subfolder", () => {
  assert.deepEqual(parsePlan('{ "moves": [{ "from": "a/b/", "to": "c" }] }'), {
    moves: [{ from: "a/b", to: "c" }],
  });
  assert.deepEqual(parsePlan('{ "moves": [], "testSubfolder": "test" }'), {
    moves: [],
    testSubfolder: "test",
  });
  assert.throws(() => parsePlan("{}"), /A move plan is/u);
  assert.throws(
    () => parsePlan('{ "moves": [{ "from": "a" }] }'),
    /Move 1 needs/u,
  );
  assert.throws(
    () => parsePlan('{ "moves": [], "testSubfolder": "a/b" }'),
    /one folder name/u,
  );
});

const scopeFiles = [
  "src/session/create.ts",
  "src/session/create.test.ts",
  "src/session/resume.spec.ts",
  "src/session/session.test.ts",
  "src/session/test/old.test.ts",
  "src/session/inner/deep.integration.test.ts",
  "src/storage/db.test.mjs",
  "src/other/x.test.ts",
];

void test("a test subfolder takes every test an entry covers, after its rename, and leaves the rest", () => {
  const { errors, map } = planMoves(
    {
      moves: [
        { from: "src/session", to: "src/work/session" },
        {
          from: "src/session/session.test.ts",
          to: "src/work/session/run.test.ts",
        },
        { from: "src/storage", to: "src/storage" },
      ],
      testSubfolder: "test",
    },
    scopeFiles,
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(Object.fromEntries(map), {
    "src/session/create.test.ts": "src/work/session/test/create.test.ts",
    "src/session/create.ts": "src/work/session/create.ts",
    "src/session/inner/deep.integration.test.ts":
      "src/work/session/inner/test/deep.integration.test.ts",
    "src/session/resume.spec.ts": "src/work/session/test/resume.spec.ts",
    "src/session/session.test.ts": "src/work/session/test/run.test.ts",
    "src/session/test/old.test.ts": "src/work/session/test/old.test.ts",
    "src/storage/db.test.mjs": "src/storage/test/db.test.mjs",
  });
});

void test("a plan that moves a path twice or mixes a file and a folder at one path is refused", () => {
  const { errors } = planMoves(
    {
      moves: [
        { from: "src/a.ts", to: "src/x.ts" },
        { from: "src/a.ts", to: "src/y.ts" },
        { from: "src/b.ts", to: "src/keep.ts/b.ts" },
        { from: "src/c.ts", to: "src/dir" },
      ],
    },
    ["src/a.ts", "src/b.ts", "src/c.ts", "src/keep.ts", "src/dir/d.ts"],
  );
  assert.deepEqual(errors, [
    '"src/a.ts" is moved by more than one entry',
    "src/keep.ts/b.ts would need src/keep.ts, a file, as a folder",
    "src/dir would land on the folder of src/dir/d.ts",
  ]);
});

void test("a chain or a swap of moves is a valid plan", () => {
  const { errors, map } = planMoves(
    {
      moves: [
        { from: "src/a.ts", to: "src/b.ts" },
        { from: "src/b.ts", to: "src/a.ts" },
        { from: "src/c.ts", to: "src/d.ts" },
        { from: "src/d.ts", to: "src/e.ts" },
      ],
    },
    ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"],
  );
  assert.deepEqual(errors, []);
  assert.equal(map.size, 4);
});
