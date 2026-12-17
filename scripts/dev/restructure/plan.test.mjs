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
  const { errors, map } = planMoves(folderAndRename, files);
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
    [{ from: "services/node/src/pair", to: "services/node/src/x" }],
    ["services/node/src/pair/a.ts", "services/node/src/pairing/b.ts"],
  );
  assert.deepEqual([...map.keys()], ["services/node/src/pair/a.ts"]);
});

void test("a plan that names nothing, overwrites a staying file or merges two files is refused", () => {
  const { errors } = planMoves(
    [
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
    files,
  );
  assert.deepEqual(errors, [
    '"services/node/src/gone" names no tracked file or folder',
    "services/node/src/pairing/store.ts would overwrite services/node/src/session/run.ts, which stays",
    "services/node/src/pairing/pairing-store.ts and services/node/src/pairing/index.ts would both move to services/node/src/one.ts",
  ]);
});

void test("a plan file is a list of from and to paths", () => {
  assert.deepEqual(parsePlan('{ "moves": [{ "from": "a/b/", "to": "c" }] }'), [
    { from: "a/b", to: "c" },
  ]);
  assert.throws(() => parsePlan("{}"), /A move plan is/u);
  assert.throws(
    () => parsePlan('{ "moves": [{ "from": "a" }] }'),
    /Move 1 needs/u,
  );
});
