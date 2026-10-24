import assert from "node:assert/strict";
import test from "node:test";

import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { loadPiTui } from "./pi-tui.js";
import { TerminalFailure } from "./terminal.js";

void test("reports pi-tui as missing when it cannot be imported", async () => {
  const exit = await Effect.runPromise(
    Effect.exit(
      loadPiTui(() => Promise.reject(new Error("Cannot find package"))),
    ),
  );
  assert.ok(Exit.isFailure(exit));
  const error = Cause.squash(exit.cause);
  assert.ok(error instanceof TerminalFailure);
  assert.equal(error.reason, "missing");
});

void test("builds a surface on the installed pi-tui without touching the terminal", async () => {
  const surface = await Effect.runPromise(loadPiTui());
  assert.equal(surface.matches("q", "q"), true);
  assert.equal(surface.matches("x", "q"), false);
  assert.equal(surface.matches("\u0003", "ctrl+c"), true);
  assert.equal(surface.matches("q", "ctrl+c"), false);
  const { columns, rows } = surface.size();
  assert.ok(columns > 0);
  assert.ok(rows > 0);
});
