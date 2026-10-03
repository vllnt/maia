import assert from "node:assert/strict";
import test from "node:test";

import {
  APPROVAL_GROUPS,
  APPROVAL_LEAVES,
  CONNECTION_GROUPS,
  CONNECTION_LEAVES,
  EXECUTION_GROUPS,
  EXECUTION_LEAVES,
  LOCAL_GROUPS,
  LOCAL_LEAVES,
  NODE_GROUPS,
  NODE_LEAVES,
  PROJECT_GROUPS,
  PROJECT_LEAVES,
  RUN_GROUPS,
  RUN_LEAVES,
  SAFETY_GROUPS,
  SAFETY_LEAVES,
  SESSION_GROUPS,
  SESSION_LEAVES,
  TERMINAL_GROUPS,
  TERMINAL_LEAVES,
} from "./index.js";

const FRAGMENTS = [
  [APPROVAL_GROUPS, APPROVAL_LEAVES],
  [CONNECTION_GROUPS, CONNECTION_LEAVES],
  [EXECUTION_GROUPS, EXECUTION_LEAVES],
  [LOCAL_GROUPS, LOCAL_LEAVES],
  [NODE_GROUPS, NODE_LEAVES],
  [PROJECT_GROUPS, PROJECT_LEAVES],
  [RUN_GROUPS, RUN_LEAVES],
  [SAFETY_GROUPS, SAFETY_LEAVES],
  [SESSION_GROUPS, SESSION_LEAVES],
  [TERMINAL_GROUPS, TERMINAL_LEAVES],
] as const;

const rootOf = (text: string): string => text.split(" ")[0] ?? "";

void test("keeps each root command in exactly one fragment", () => {
  const owners = FRAGMENTS.map(
    ([groups, rows]) =>
      new Set([
        ...groups.map(([path]) => rootOf(path)),
        ...rows.map(([usage]) => rootOf(usage)),
      ]),
  );
  const roots = owners.flatMap((owned) => [...owned]);
  assert.equal(new Set(roots).size, roots.length);
});

void test("writes every summary as one sentence and every usage once", () => {
  const rows = FRAGMENTS.flatMap(([, leaves]) => [...leaves]);
  const groups = FRAGMENTS.flatMap(([entries]) => [...entries]);
  const summaries = [
    ...rows.map((row) => row[3]),
    ...groups.map(([, summary]) => summary),
  ];
  assert.deepEqual(
    summaries.filter((summary) => !/^[A-Z].*\.$/u.test(summary)),
    [],
  );
  const usages = rows.map(([usage]) => usage);
  assert.equal(new Set(usages).size, usages.length);
  assert.equal(new Set(groups.map(([path]) => path)).size, groups.length);
});
