import assert from "node:assert/strict";
import test from "node:test";

import { makeTestCli, unexpected } from "../../testing/cli.js";

import { createIo, makeDependencies } from "./testing/dependencies.js";

void test("rejects invalid turn input before SDK I/O", async () => {
  let calls = 0;
  const cli = makeTestCli(
    makeDependencies({
      interruptTurn: () => {
        calls += 1;
        return unexpected();
      },
      sendTurn: () => {
        calls += 1;
        return unexpected();
      },
    }),
  );

  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "send",
        "--session",
        "session_01",
        "--prompt-stdin",
        "--expected-revision",
        "9223372036854775808",
      ],
      "0.0.0",
      createIo().io,
    ),
    64,
  );
  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "send",
        "--session",
        "session_01",
        "--expected-revision",
        "1",
      ],
      "0.0.0",
      createIo().io,
    ),
    64,
  );
  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "interrupt",
        "turn_01",
        "--expected-session-revision",
        "9223372036854775808",
      ],
      "0.0.0",
      createIo().io,
    ),
    64,
  );
  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "interrupt",
        "turn_01",
        "--prompt-stdin",
        "--expected-session-revision",
        "1",
      ],
      "0.0.0",
      createIo().io,
    ),
    64,
  );
  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "interrupt",
        "turn_01",
        "--include-content",
        "--expected-session-revision",
        "1",
      ],
      "0.0.0",
      createIo().io,
    ),
    64,
  );
  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "interrupt",
        "turn_01",
        "--runtime-turn-id",
        "codex_turn_01",
        "--expected-session-revision",
        "1",
      ],
      "0.0.0",
      createIo().io,
    ),
    64,
  );
  assert.equal(
    await cli(
      ["session", "turn", "interrupt", "turn_01"],
      "0.0.0",
      createIo().io,
    ),
    64,
  );
  assert.equal(calls, 0);
});
