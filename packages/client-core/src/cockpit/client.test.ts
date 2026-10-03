import assert from "node:assert/strict";
import test from "node:test";

import { MaiaClientError } from "@maiaos/sdk";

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
  assert.equal(
    toCockpitError("session.list", native("request_denied")).reason,
    "denied",
  );
  assert.equal(
    toCockpitError("session.list", new Error("x")).reason,
    "offline",
  );
});
