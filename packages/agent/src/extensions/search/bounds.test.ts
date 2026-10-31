// The cases from an earlier private harness configuration extensions/pi-search/search.test.mjs at
// commit b90808fbd2e51301ab8351367c69c5166c44ead7 (D-069).
import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_SEARCH_LIMIT,
  MAXIMUM_SEARCH_LIMIT,
  resolveSearchLimit,
} from "./bounds.js";

void test("applies the default limit and allows scoped raises", () => {
  assert.deepEqual(resolveSearchLimit({}), {
    limit: DEFAULT_SEARCH_LIMIT,
    ok: true,
  });
  assert.deepEqual(resolveSearchLimit({ limit: 80 }), { limit: 80, ok: true });
  assert.deepEqual(resolveSearchLimit({ limit: 120, path: "src" }), {
    limit: 120,
    ok: true,
  });
  assert.deepEqual(resolveSearchLimit({ glob: "*.ts", limit: 120 }), {
    limit: 120,
    ok: true,
  });
  assert.deepEqual(resolveSearchLimit({ limit: 12.9 }), {
    limit: 12,
    ok: true,
  });
});

void test("rejects unscoped, oversized and invalid limits", () => {
  assert.equal(resolveSearchLimit({ limit: 120 }).ok, false);
  assert.equal(resolveSearchLimit({ limit: 120, path: "   " }).ok, false);
  assert.equal(
    resolveSearchLimit({ limit: MAXIMUM_SEARCH_LIMIT + 1, path: "src" }).ok,
    false,
  );
  assert.equal(resolveSearchLimit({ limit: 0 }).ok, false);
  assert.equal(resolveSearchLimit({ limit: Number.NaN }).ok, false);
});
