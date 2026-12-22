import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { makeTestCli } from "../testing/cli.js";

import {
  createIo,
  makeDependencies,
  recordedAt,
  terminal,
} from "./testing/node.js";

const unavailableCreation = (commandId: string) => ({
  ok: true as const,
  value: {
    accepted: false as const,
    delivery: "new" as const,
    method: "terminal.create" as const,
    receipt: {
      actorId: "actor_local_user",
      aggregateRevision: "1",
      commandId,
      createdAt: recordedAt,
      eventCursor: "1",
      method: "terminal.create" as const,
      receiptId: "receipt_terminal_01",
      schemaVersion: 1 as const,
      state: "succeeded" as const,
      target: { id: terminal.id, type: "terminal" as const },
      updatedAt: recordedAt,
    },
    terminal,
  },
});

const runUnavailableCreate = async (json: boolean) => {
  const capture = createIo();
  let observedCommandId = "";
  const cli = makeTestCli(
    makeDependencies({
      createTerminal: (input) => {
        observedCommandId = input.commandId ?? "";
        return Effect.succeed(unavailableCreation(observedCommandId));
      },
    }),
  );
  assert.equal(
    await cli(
      [
        "terminal",
        "create",
        "--workspace",
        terminal.workspaceId,
        "--command-id",
        "command_terminal_01",
        ...(json ? ["--json"] : []),
      ],
      "0.0.0",
      capture.io,
    ),
    69,
  );
  assert.equal(observedCommandId, "command_terminal_01");
  assert.deepEqual(capture.stdout, []);
  const message =
    "terminal_01 is unavailable on this darwin Node (terminal_containment_unsupported); receipt receipt_terminal_01 records it.";
  if (json) {
    assert.deepEqual(JSON.parse(capture.stderr.join("")), {
      error: {
        code: "terminal_containment_unsupported",
        message,
        retryable: false,
      },
      ok: false,
    });
  } else {
    assert.equal(capture.stderr.join(""), `maia: ${message}\n`);
  }
};

void test("fails an unavailable terminal create with its typed code, exit 69, in JSON", async () => {
  await runUnavailableCreate(true);
});

void test("fails an unavailable terminal create with its typed code, exit 69, in text", async () => {
  await runUnavailableCreate(false);
});

void test("classifies unexpected terminal command failures as software errors", async () => {
  const capture = createIo();
  const cli = makeTestCli(
    makeDependencies({
      showTerminal: () =>
        Effect.die(new Error("private implementation failure")),
    }),
  );

  assert.equal(
    await cli(
      ["terminal", "show", "terminal_01", "--json"],
      "0.0.0",
      capture.io,
    ),
    70,
  );
  assert.deepEqual(JSON.parse(capture.stderr.join("")), {
    error: {
      code: "internal_error",
      message: "Maia CLI command failed.",
      retryable: false,
    },
    ok: false,
  });
  assert.deepEqual(capture.stdout, []);
  assert.doesNotMatch(
    capture.stderr.join(""),
    /private implementation failure/u,
  );
});

void test("maia terminal wait forwards options, prints text and JSON, and refuses invalid flags", async () => {
  const seen: unknown[] = [];
  const io = createIo();
  const cli = makeTestCli(
    makeDependencies({
      waitTerminal: (input) => {
        seen.push(input);
        return Effect.succeed({
          ok: true as const,
          value: {
            cursor: "7",
            excerpt: "listening on :8080\n",
            method: "terminal.wait" as const,
            reason:
              input.until === "exit" ? ("exit" as const) : ("pattern" as const),
            ...(input.until === "exit" ? { exitCode: 0 } : {}),
            terminalId: input.terminalId,
          },
        });
      },
    }),
  );
  assert.equal(
    await cli(
      [
        "terminal",
        "wait",
        "terminal_01",
        "--until",
        "pattern",
        "--pattern",
        "listening on :(\\d+)",
        "--regex",
        "--timeout-ms",
        "5000",
        "--after",
        "2",
      ],
      "0.0.0",
      io.io,
    ),
    0,
  );
  assert.deepEqual(seen[0], {
    afterCursor: "2",
    pattern: "listening on :(\\d+)",
    patternMode: "regex",
    terminalId: "terminal_01",
    timeoutMs: 5000,
    until: "pattern",
  });
  assert.equal(io.stdout.join(""), "pattern\t7\nlistening on :8080\n");

  const jsonIo = createIo();
  assert.equal(
    await cli(
      ["--json", "terminal", "wait", "terminal_01"],
      "0.0.0",
      jsonIo.io,
    ),
    0,
  );
  assert.deepEqual(seen[1], { terminalId: "terminal_01", until: "exit" });
  assert.deepEqual(JSON.parse(jsonIo.stdout.join("")), {
    ok: true,
    result: {
      command: "terminal.wait",
      result: {
        cursor: "7",
        excerpt: "listening on :8080\n",
        exitCode: 0,
        method: "terminal.wait",
        reason: "exit",
        terminalId: "terminal_01",
      },
    },
  });

  const badIo = createIo();
  assert.equal(
    await cli(
      ["terminal", "wait", "terminal_01", "--pattern", "(a)\\1", "--regex"],
      "0.0.0",
      badIo.io,
    ),
    64,
  );
  assert.equal(
    await cli(
      [
        "terminal",
        "wait",
        "terminal_01",
        "--until",
        "quiet",
        "--quiet-ms",
        "50",
      ],
      "0.0.0",
      badIo.io,
    ),
    64,
  );
  assert.equal(seen.length, 2);
});

void test("maia terminal screen prints rows in human mode, structured JSON in --json mode, and rejects missing id", async () => {
  const seen: unknown[] = [];
  const snapshot = {
    altScreen: true,
    cols: 20,
    cursor: { col: 3, row: 1, visible: false },
    cursorSeq: "12",
    method: "terminal.screen" as const,
    rows: ["┌───┐", "alt"],
    rowsCount: 2,
    terminalId: "terminal_01",
    title: "tui",
    truncated: false,
  };
  const cli = makeTestCli(
    makeDependencies({
      readTerminalScreen: (input) => {
        seen.push(input);
        return Effect.succeed({ ok: true, value: snapshot });
      },
    }),
  );

  const io = createIo();
  assert.equal(
    await cli(["terminal", "screen", "terminal_01"], "0.0.0", io.io),
    0,
  );
  assert.deepEqual(seen[0], { terminalId: "terminal_01" });
  assert.equal(io.stdout.join(""), "┌───┐\nalt\n");

  const jsonIo = createIo();
  assert.equal(
    await cli(
      ["--json", "terminal", "screen", "terminal_01"],
      "0.0.0",
      jsonIo.io,
    ),
    0,
  );
  assert.deepEqual(JSON.parse(jsonIo.stdout.join("")), {
    ok: true,
    result: {
      command: "terminal.screen",
      result: snapshot,
    },
  });

  const badIo = createIo();
  assert.equal(await cli(["terminal", "screen"], "0.0.0", badIo.io), 64);
  assert.equal(seen.length, 2);
});
