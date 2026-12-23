import assert from "node:assert/strict";

import { test } from "vitest";

import {
  controllerSql,
  generationTriggersSql,
  mutationsSql,
  mutationTriggersSql,
  observationSql,
  sessionsSql,
} from "./index.js";

const parts = [
  sessionsSql,
  generationTriggersSql,
  observationSql,
  controllerSql,
  mutationsSql,
  mutationTriggersSql,
];

const LIVE_TABLES = [
  "terminal_live_generations",
  "terminal_live_sessions",
  "terminal_live_chunks",
  "terminal_live_events",
  "terminal_live_observers",
  "terminal_live_controller_requests",
  "terminal_live_controller_leases",
  "terminal_live_mutations",
];

test("each part is a whole run of statements", () => {
  parts.forEach((part) => {
    assert.ok(part.startsWith("\nCREATE "));
    assert.ok(part.endsWith(";\n"));
  });
});

test("the parts create each live terminal table exactly once", () => {
  const sql = parts.join("\n");
  LIVE_TABLES.forEach((table) => {
    assert.equal(sql.split(`CREATE TABLE ${table} (`).length - 1, 1, table);
  });
  assert.equal(sql.split("CREATE TABLE ").length - 1, LIVE_TABLES.length);
});
