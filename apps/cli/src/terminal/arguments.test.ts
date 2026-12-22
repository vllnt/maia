import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_TERMINAL_COLUMNS,
  MAX_TERMINAL_CONTROLLER_LEASE_MS,
  MAX_TERMINAL_INPUT_SEQUENCE,
  MAX_TERMINAL_ROWS,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { makeTestCli, unexpected } from "../testing/cli.js";

import {
  controllerFenceArguments,
  createIo,
  makeDependencies,
  nodeUnavailable,
} from "./testing/node.js";

void test("rejects argv and oversized terminal pages before I/O", async () => {
  const capture = createIo();
  let calls = 0;
  const cli = makeTestCli(
    makeDependencies({
      createTerminal: () => {
        calls += 1;
        return unexpected();
      },
      readTerminal: () => {
        calls += 1;
        return unexpected();
      },
    }),
  );

  assert.equal(
    await cli(
      [
        "terminal",
        "create",
        "--workspace",
        "workspace_01",
        "--",
        "/bin/sh",
        "--json",
      ],
      "0.0.0",
      capture.io,
    ),
    64,
  );
  assert.equal(
    await cli(
      ["terminal", "read", "terminal_01", "--limit", "9", "--json"],
      "0.0.0",
      capture.io,
    ),
    64,
  );
  assert.equal(calls, 0);
  assert.equal(capture.stderr.length, 2);
});

void test("passes a program and its argv after '--' to an interactive create", async () => {
  const inputs: unknown[] = [];
  const capture = createIo();
  const cli = makeTestCli(
    makeDependencies({
      createTerminal: (input) => {
        inputs.push(input);
        return nodeUnavailable();
      },
    }),
  );
  const create = [
    "--json",
    "terminal",
    "create",
    "--workspace",
    "workspace_01",
    "--interactive",
  ];
  assert.equal(
    await cli(
      [...create, "--", "codex", "--model", "a b", "--json"],
      "0.0.0",
      capture.io,
    ),
    69,
  );
  assert.equal(await cli([...create, "--"], "0.0.0", capture.io), 64);
  assert.deepEqual(inputs, [
    {
      columns: 80,
      interactive: true,
      program: { argv: ["--model", "a b", "--json"], name: "codex" },
      rows: 24,
      workspaceId: "workspace_01",
    },
  ]);
});

void test("rejects invalid terminal metadata before consuming stdin", async () => {
  let stdinCalls = 0;
  let dependencyCalls = 0;
  const capture = createIo(() =>
    Effect.sync(() => {
      stdinCalls += 1;
      return "private\n";
    }),
  );
  const cli = makeTestCli(
    makeDependencies({
      writeTerminalInput: () => {
        dependencyCalls += 1;
        return nodeUnavailable();
      },
    }),
  );
  const valid = [
    "terminal",
    "input",
    "write",
    "terminal_01",
    ...controllerFenceArguments,
    "--input-id",
    "input_01",
    "--input-sequence",
    "1",
    "--input-stdin",
    "--json",
  ];
  const missingController = valid.filter(
    (value, index) =>
      value !== "--controller-id" && valid[index - 1] !== "--controller-id",
  );
  const invalidSequence = valid.map((value, index) =>
    valid[index - 1] === "--input-sequence"
      ? String(MAX_TERMINAL_INPUT_SEQUENCE + 1)
      : value,
  );
  const invalidTerminalId = valid.map((value) =>
    value === "terminal_01" ? "?" : value,
  );
  assert.equal(await cli(missingController, "0.0.0", capture.io), 64);
  assert.equal(await cli(invalidSequence, "0.0.0", capture.io), 64);
  assert.equal(await cli(invalidTerminalId, "0.0.0", capture.io), 64);
  assert.equal(
    await cli(["terminal", "close", "--json"], "0.0.0", capture.io),
    64,
  );
  assert.equal(stdinCalls, 0);
  assert.equal(dependencyCalls, 0);
  assert.match(
    capture.stderr.join(""),
    /The terminal input metadata is invalid\./u,
  );
  assert.match(capture.stderr.join(""), /"usage":\["maia terminal close/u);
});

void test("enforces viewport and lease caps and rejects unexposed methods", async () => {
  let createCalls = 0;
  let requestCalls = 0;
  const capture = createIo();
  const cli = makeTestCli(
    makeDependencies({
      createTerminal: () => {
        createCalls += 1;
        return nodeUnavailable();
      },
      requestTerminalController: () => {
        requestCalls += 1;
        return nodeUnavailable();
      },
    }),
  );
  const invoke = (arguments_: readonly string[]) =>
    cli([...arguments_, "--json"], "0.0.0", capture.io);
  await invoke([
    "terminal",
    "create",
    "--workspace",
    "workspace_01",
    "--interactive",
    "--columns",
    String(MAX_TERMINAL_COLUMNS),
    "--rows",
    String(MAX_TERMINAL_ROWS),
  ]);
  await invoke([
    "terminal",
    "create",
    "--workspace",
    "workspace_01",
    "--interactive",
    "--columns",
    String(MAX_TERMINAL_COLUMNS + 1),
  ]);
  await invoke([
    "terminal",
    "controller",
    "request",
    "create",
    "--terminal",
    "terminal_01",
    "--terminal-generation",
    "1",
    "--lease-ms",
    String(MAX_TERMINAL_CONTROLLER_LEASE_MS),
  ]);
  await invoke([
    "terminal",
    "controller",
    "request",
    "create",
    "--terminal",
    "terminal_01",
    "--terminal-generation",
    "1",
    "--lease-ms",
    String(MAX_TERMINAL_CONTROLLER_LEASE_MS + 1),
  ]);
  const inactiveCommands = [
    ["terminal", "controller", "renew", "terminal_01"],
    ["terminal", "delete", "terminal_01"],
    ["terminal", "observer", "attach", "terminal_01"],
    ["terminal", "observer", "check", "terminal_01"],
    ["terminal", "observer", "detach", "terminal_01"],
    ["terminal", "observer", "resync", "terminal_01"],
    ["terminal", "reconcile", "terminal_01"],
    ["terminal", "restart", "terminal_01"],
  ];
  await Promise.all(
    inactiveCommands.map(async (arguments_) => {
      assert.equal(await invoke(arguments_), 64);
    }),
  );
  assert.equal(createCalls, 1);
  assert.equal(requestCalls, 1);
});
