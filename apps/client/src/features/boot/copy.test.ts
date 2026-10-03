import assert from "node:assert/strict";
import test from "node:test";

import { bootLine } from "./copy.ts";

void test("the boot screen says one plain line for each phase", () => {
  assert.equal(bootLine({ phase: "checking" }), "Connecting to Maia…");
  assert.equal(bootLine({ phase: "waiting" }), "Starting Maia…");
  assert.equal(
    bootLine({ phase: "stopped", reason: "node_not_running" }),
    "Maia isn’t running.",
  );
  assert.equal(
    bootLine({ phase: "stopped", reason: "readiness_timeout" }),
    "Maia is taking too long to start.",
  );
  assert.equal(
    bootLine({ phase: "stopped", reason: "host_unreachable" }),
    "This window can’t reach the Maia app, so it can’t tell whether Maia is running.",
  );
});
