import assert from "node:assert/strict";
import test from "node:test";

import { densityFor, gutterFor } from "./layout.ts";

void test("the four Pencil core frames map to their densities", () => {
  assert.equal(densityFor(1600), "wide");
  assert.equal(densityFor(1376), "wide");
  assert.equal(densityFor(1032), "medium");
  assert.equal(densityFor(390), "compact");
  assert.equal(gutterFor("compact"), "space4");
  assert.equal(gutterFor("wide"), "space6");
});
