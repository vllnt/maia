import assert from "node:assert/strict";
import test from "node:test";

import { MaiaClientError } from "@maiaos/sdk";

import { NODE_CONNECTING } from "../node-registry/index.js";

import { toCockpitError } from "./client.js";

const refused = (code: string) =>
  new MaiaClientError("remote_error", "Refused.", {
    remoteError: { code, message: "Free a slot first.", retryable: false },
  });

const native = (reason: string) =>
  new MaiaClientError("cancelled", "Stopped.", { cause: { reason } });

void test("a Node refusal keeps its code and explanation", () => {
  const error = toCockpitError("session.create", refused("saturated"));
  assert.equal(error.reason, "refused");
  assert.equal(error.code, "saturated");
  assert.equal(error.detail, "Free a slot first.");
  assert.equal(
    toCockpitError("session.show", refused("resource_not_found")).reason,
    "refused",
  );
  assert.equal(
    toCockpitError("session.list", refused("authorization_failed")).reason,
    "denied",
  );
});

void test("a mutation the Node never answered may have committed", () => {
  const lost = new MaiaClientError("transport_failure", "Lost.");
  assert.equal(toCockpitError("session.list", lost).reason, "offline");
  assert.equal(
    toCockpitError("session.stop", lost, true).reason,
    "outcome_unknown",
  );
});

void test("the native confirmation reasons stay the cockpit's own", () => {
  assert.equal(
    toCockpitError("session.stop", native("confirmation_declined")).reason,
    "declined",
  );
  const busy = toCockpitError(
    "session.stop",
    native("confirmation_unavailable"),
  );
  assert.equal(busy.reason, "sheet_busy");
  const gate = toCockpitError("approval.respond", native("request_denied"));
  assert.equal(gate.reason, "denied");
  // The Desktop bridge refused it; the Node never saw it.
  assert.equal(
    gate.message,
    "The Desktop bridge refused this request; nothing was applied.",
  );
  assert.equal(
    toCockpitError("session.list", refused("authorization_failed")).message,
    "The Node denied this request.",
  );
  assert.equal(
    toCockpitError("session.list", new Error("x")).reason,
    "offline",
  );
});

const bridge = (reason: string, detail?: unknown) =>
  new MaiaClientError("transport_failure", "The Desktop request failed.", {
    cause: { reason, ...(detail === undefined ? {} : { detail }) },
  });

void test("a remote bridge that is opening or unreachable keeps its reason, bounded", () => {
  const connecting = toCockpitError("session.list", bridge(NODE_CONNECTING));
  assert.equal(connecting.reason, "offline");
  assert.equal(connecting.code, NODE_CONNECTING);
  assert.equal(connecting.detail, undefined);

  const refused =
    "ssh: connect to host vps.example port 22: Connection refused";
  const unreachable = toCockpitError(
    "session.list",
    bridge("node_unreachable", refused),
  );
  assert.deepEqual(
    [unreachable.reason, unreachable.code, unreachable.detail],
    ["offline", "node_unreachable", refused],
  );
  assert.equal(
    toCockpitError("session.list", bridge("node_unreachable", "x".repeat(900)))
      .detail?.length,
    240,
  );
  assert.equal(
    toCockpitError("session.list", bridge("node_unreachable", { text: "no" }))
      .detail,
    undefined,
  );
  assert.equal(
    toCockpitError("session.list", bridge("transport_failed", refused)).detail,
    undefined,
  );
});
