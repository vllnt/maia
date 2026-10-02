import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { COCKPIT_OPERATIONS } from "@maiaos/client-core/cockpit";

/** The operations `node_request` admits, as the Rust bridge lists them. */
const exposedByBridge = async (): Promise<ReadonlySet<string>> => {
  const source = await readFile(
    new URL(
      "../../../../desktop/src-tauri/src/node_methods.rs",
      import.meta.url,
    ),
    "utf8",
  );
  return new Set(
    [...source.matchAll(/\("([a-z][a-z0-9.-]+)", DesktopRisk::/gu)].map(
      (match) => match[1] ?? "",
    ),
  );
};

void test("every operation the cockpit sends is exposed by the Desktop bridge", async () => {
  const exposed = await exposedByBridge();
  assert.ok(exposed.size > 40, "the bridge method table was not found");
  assert.deepEqual(
    COCKPIT_OPERATIONS.filter((operation) => !exposed.has(operation)),
    [],
  );
});
