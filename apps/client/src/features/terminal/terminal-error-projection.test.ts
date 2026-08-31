import assert from "node:assert/strict";
import test from "node:test";

import { TerminalClientError } from "./terminal-client-port.ts";
import { projectTerminalOperatorError } from "./terminal-error-projection.ts";

void test("terminal operator errors use a stable Maia-owned vocabulary", () => {
  const secret = "/Users/private/.maia/node.json token=super-secret";
  const error = new TerminalClientError({
    message: secret,
    operation: "show",
    reason: "offline",
  });

  const projected = projectTerminalOperatorError(error, "connection");
  assert.equal(projected, "The local Maia node is unavailable.");
  assert.equal(projected.includes(secret), false);
});

void test("unknown native errors never expose their raw message", () => {
  const projected = projectTerminalOperatorError(
    new Error("connect ECONNREFUSED /private/socket"),
    "binding",
  );

  assert.equal(
    projected,
    "The terminal could not be attached to the local Maia node.",
  );
  assert.equal(projected.includes("/private/socket"), false);
});
