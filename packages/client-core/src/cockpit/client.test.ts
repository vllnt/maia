import assert from "node:assert/strict";
import test from "node:test";

import { MaiaClientError } from "@maiaos/sdk";

import { NODE_CONNECTING } from "../node-registry/index.js";

import { toCockpitError } from "./client.js";

const native = (reason: string, detail?: unknown) =>
  new MaiaClientError("transport_failure", "The Desktop request failed.", {
    cause: { reason, ...(detail === undefined ? {} : { detail }) },
  });

void test("a remote bridge that is opening or unreachable keeps its reason, bounded", () => {
  const connecting = toCockpitError("session.list", native(NODE_CONNECTING));
  assert.equal(connecting.reason, "offline");
  assert.equal(connecting.code, NODE_CONNECTING);
  assert.equal(connecting.detail, undefined);

  const refused =
    "ssh: connect to host vps.example port 22: Connection refused";
  const unreachable = toCockpitError(
    "session.list",
    native("node_unreachable", refused),
  );
  assert.deepEqual(
    [unreachable.reason, unreachable.code, unreachable.detail],
    ["offline", "node_unreachable", refused],
  );
  assert.equal(
    toCockpitError("session.list", native("node_unreachable", "x".repeat(900)))
      .detail?.length,
    240,
  );
  assert.equal(
    toCockpitError("session.list", native("node_unreachable", { text: "no" }))
      .detail,
    undefined,
  );
  assert.equal(
    toCockpitError("session.list", native("transport_failed", refused)).detail,
    undefined,
  );
});
