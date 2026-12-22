import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { makeTestCli } from "../testing/cli.js";

import {
  controllerFenceArguments,
  createIo,
  liveCapability,
  makeDependencies,
  nodeUnavailable,
} from "./testing/node.js";

void test("parses the bounded interactive create and controller lifecycle", async () => {
  const inputs: Record<string, unknown> = {};
  const capture = createIo();
  const cli = makeTestCli(
    makeDependencies({
      acquireTerminalController: (input) => {
        inputs.acquire = input;
        return nodeUnavailable();
      },
      createTerminal: (input) => {
        inputs.create = input;
        return nodeUnavailable();
      },
      releaseTerminalController: (input) => {
        inputs.release = input;
        return nodeUnavailable();
      },
      requestTerminalController: (input) => {
        inputs.request = input;
        return nodeUnavailable();
      },
      showTerminalControllerRequest: (input) => {
        inputs.show = input;
        return nodeUnavailable();
      },
    }),
  );
  const invoke = (arguments_: readonly string[]) =>
    cli([...arguments_, "--json"], "0.0.0", capture.io);

  assert.equal(
    await invoke([
      "terminal",
      "create",
      "--workspace",
      "workspace_01",
      "--interactive",
      "--columns",
      "100",
      "--rows",
      "40",
      "--command-id",
      "command_create_01",
    ]),
    69,
  );
  assert.equal(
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
      "30000",
      "--command-id",
      "command_request_01",
    ]),
    69,
  );
  assert.equal(
    await invoke([
      "terminal",
      "controller",
      "request",
      "show",
      "controller_request_01",
      "--terminal",
      "terminal_01",
      "--terminal-generation",
      "1",
    ]),
    69,
  );
  assert.equal(
    await invoke([
      "terminal",
      "controller",
      "acquire",
      "terminal_01",
      "--request",
      "controller_request_01",
      "--terminal-generation",
      "1",
      "--expected-revision",
      "7",
      "--command-id",
      "command_acquire_01",
    ]),
    69,
  );
  assert.equal(
    await invoke([
      "terminal",
      "controller",
      "release",
      "terminal_01",
      ...controllerFenceArguments,
      "--command-id",
      "command_release_01",
    ]),
    69,
  );
  assert.deepEqual(inputs, {
    acquire: {
      commandId: "command_acquire_01",
      controllerRequestId: "controller_request_01",
      expectedTerminalRevision: "7",
      terminalGeneration: 1,
      terminalId: "terminal_01",
    },
    create: {
      columns: 100,
      commandId: "command_create_01",
      interactive: true,
      rows: 40,
      workspaceId: "workspace_01",
    },
    release: {
      commandId: "command_release_01",
      controller: {
        epoch: "2",
        expiresAt: "2026-08-12T09:00:00.000Z",
        id: "controller_01",
        revision: "3",
        terminalGeneration: 1,
        terminalId: "terminal_01",
      },
      expectedTerminalRevision: "9",
      terminalId: "terminal_01",
    },
    request: {
      commandId: "command_request_01",
      requestedLeaseDurationMs: 30_000,
      terminalGeneration: 1,
      terminalId: "terminal_01",
    },
    show: {
      controllerRequestId: "controller_request_01",
      terminalGeneration: 1,
      terminalId: "terminal_01",
    },
  });
});

void test("parses exact fenced resize, signal, and close commands", async () => {
  const inputs: Record<string, unknown> = {};
  const capture = createIo();
  const cli = makeTestCli(
    makeDependencies({
      closeTerminal: (input) => {
        inputs.close = input;
        return nodeUnavailable();
      },
      resizeTerminal: (input) => {
        inputs.resize = input;
        return nodeUnavailable();
      },
      signalTerminal: (input) => {
        inputs.signal = input;
        return nodeUnavailable();
      },
    }),
  );
  const invoke = (arguments_: readonly string[]) =>
    cli([...arguments_, "--json"], "0.0.0", capture.io);
  await invoke([
    "terminal",
    "resize",
    "terminal_01",
    ...controllerFenceArguments,
    "--columns",
    "120",
    "--rows",
    "50",
  ]);
  await invoke([
    "terminal",
    "signal",
    "terminal_01",
    ...controllerFenceArguments,
    "--signal",
    "interrupt",
  ]);
  await invoke([
    "terminal",
    "close",
    "terminal_01",
    ...controllerFenceArguments,
  ]);
  const expectedFence = {
    controller: {
      epoch: "2",
      expiresAt: "2026-08-12T09:00:00.000Z",
      id: "controller_01",
      revision: "3",
      terminalGeneration: 1,
      terminalId: "terminal_01",
    },
    expectedTerminalRevision: "9",
    terminalId: "terminal_01",
  };
  assert.deepEqual(inputs, {
    close: expectedFence,
    resize: { ...expectedFence, columns: 120, rows: 50 },
    signal: { ...expectedFence, signal: "interrupt" },
  });
});

void test("reads terminal bytes only from bounded stdin and preserves unknown truth", async () => {
  let observedInput: unknown;
  let stdinRequests = 0;
  const capture = createIo((request) => {
    stdinRequests += 1;
    assert.deepEqual(request, {
      label: "terminal input",
      maxBytes: 32 * 1024,
      maxChunks: 1024,
    });
    return Effect.succeed("printf 'ready\\n'\n");
  });
  const cli = makeTestCli(
    makeDependencies({
      writeTerminalInput: (input) => {
        observedInput = input;
        return Effect.succeed({
          ok: true,
          value: {
            byteLength: Buffer.byteLength("printf 'ready\\n'\n"),
            capability: liveCapability,
            commandId: "command_write_01",
            inputId: "input_01",
            inputSequence: 1,
            method: "terminal.input.write",
            mutationSequence: 5,
            nativeOperationSequence: 3,
            operation: "write",
            outcome: "outcome_unknown",
            reconciliation: "terminal.mutation.reconcile-required",
            replay: "forbidden",
            sha256:
              "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            terminalGeneration: 1,
            terminalId: "terminal_01",
          },
        });
      },
    }),
  );
  assert.equal(
    await cli(
      [
        "terminal",
        "input",
        "write",
        "terminal_01",
        ...controllerFenceArguments,
        "--input-id",
        "input_01",
        "--input-sequence",
        "1",
        "--command-id",
        "command_write_01",
        "--input-stdin",
        "--json",
      ],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  assert.equal(stdinRequests, 1);
  assert.deepEqual(observedInput, {
    bytesBase64: Buffer.from("printf 'ready\\n'\n").toString("base64"),
    commandId: "command_write_01",
    controller: {
      epoch: "2",
      expiresAt: "2026-08-12T09:00:00.000Z",
      id: "controller_01",
      revision: "3",
      terminalGeneration: 1,
      terminalId: "terminal_01",
    },
    expectedTerminalRevision: "9",
    inputId: "input_01",
    inputSequence: 1,
    terminalId: "terminal_01",
  });
  const output = JSON.parse(capture.stdout.join(""));
  assert.equal(output.result.result.outcome, "outcome_unknown");
  assert.equal(output.result.result.replay, "forbidden");
  assert.equal(
    output.result.result.reconciliation,
    "terminal.mutation.reconcile-required",
  );
});

void test("writes typed text and named keys without reading stdin", async () => {
  const written: string[] = [];
  let stdinCalls = 0;
  const capture = createIo(() =>
    Effect.sync(() => {
      stdinCalls += 1;
      return "";
    }),
  );
  const cli = makeTestCli(
    makeDependencies({
      writeTerminalInput: (input) => {
        written.push(Buffer.from(input.bytesBase64, "base64").toString());
        return nodeUnavailable();
      },
    }),
  );
  const base = [
    "terminal",
    "input",
    "write",
    "terminal_01",
    ...controllerFenceArguments,
    "--input-id",
    "input_01",
    "--input-sequence",
    "1",
    "--json",
  ];
  await cli(
    [...base, "--text", "ls", "--keys", "Enter C-c"],
    "0.0.0",
    capture.io,
  );
  assert.deepEqual(written, ["ls\r\u0003"]);
  await cli([...base, "--keys", "Enter", "--text", "abc"], "0.0.0", capture.io);
  assert.deepEqual(written.at(-1), "\rabc");
  assert.equal(
    await cli([...base, "--keys", "enter"], "0.0.0", capture.io),
    64,
  );
  assert.equal(
    await cli([...base, "--keys", "Tab", "--input-stdin"], "0.0.0", capture.io),
    64,
  );
  assert.equal(await cli(base, "0.0.0", capture.io), 64);
  assert.equal(stdinCalls, 0);
});
