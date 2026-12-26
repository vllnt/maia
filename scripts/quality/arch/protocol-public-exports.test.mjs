import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  readPublicExports,
  serializePublicExports,
  snapshotPath,
} from "./protocol-public-exports.mjs";

void test("@maiaos/protocol publishes exactly the names in its export snapshot", () => {
  assert.equal(
    serializePublicExports(readPublicExports()),
    readFileSync(snapshotPath, "utf8"),
    "Public protocol names changed; review the change, then run node scripts/quality/arch/protocol-public-exports.mjs --write.",
  );
});
