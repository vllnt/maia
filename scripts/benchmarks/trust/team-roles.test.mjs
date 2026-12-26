import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { nodeOrigin } from "./team-roles.mjs";

const scratch = mkdtempSync(join(tmpdir(), "maia-team-roles-"));
test.after(() => {
  rmSync(scratch, { force: true, recursive: true });
});

/** A runtime folder holding one connection descriptor per entry of `endpoints`. @param {string} name @param {ReadonlyArray<object>} endpoints */
const runtime = (name, endpoints) => {
  const root = join(scratch, name);
  mkdirSync(root);
  endpoints.forEach((endpoint, index) => {
    mkdirSync(join(root, `profile${String(index)}`));
    writeFileSync(
      join(root, `profile${String(index)}`, "connection.json"),
      JSON.stringify({ endpoint, kind: "maia.node-api.connection" }),
    );
  });
  return root;
};

void test("the Node's origin comes from the one connection descriptor in the runtime folder", () => {
  assert.equal(
    nodeOrigin(runtime("one", [{ origin: "http://127.0.0.1:35765" }])),
    "http://127.0.0.1:35765",
  );
});

void test("no descriptor, two, or one without a loopback origin names no origin", () => {
  assert.throws(() => nodeOrigin(runtime("none", [])), /0 connection/u);
  assert.throws(
    () =>
      nodeOrigin(
        runtime("two", [
          { origin: "http://127.0.0.1:1" },
          { origin: "http://127.0.0.1:2" },
        ]),
      ),
    /2 connection/u,
  );
  assert.throws(
    () => nodeOrigin(runtime("wide", [{ origin: "http://192.0.2.1:35765" }])),
    /no loopback origin/u,
  );
});
