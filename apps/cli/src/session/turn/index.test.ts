import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import type { CliIo } from "../../index.js";
import { makeTestCli, unexpected } from "../../testing/cli.js";

import { createIo, makeDependencies } from "./testing/dependencies.js";
import { createdAt, turn } from "./testing/turns.js";

const TURN_INTERRUPT_COMPACT_BUDGET_BYTES = 768;
const TURN_INTERRUPT_AUDIT_TARGET_BYTES = 480;
const TURN_INTERRUPT_AUDIT_TOKEN_ESTIMATE = 120;

void test("parses compact turn send, show, and interrupt commands", async () => {
  let sendInput: unknown;
  let interruptInput: unknown;
  let shownTurnId = "";
  const receipt = {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_turn_01",
    createdAt,
    eventCursor: "8",
    method: "turn.send",
    receiptId: "receipt_turn_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: turn.id, type: "turn" },
    updatedAt: createdAt,
  } as const;
  const interruptedTurn = {
    ...turn,
    revision: "5",
    state: "interrupted",
  } as const;
  const interruptReceipt = {
    ...receipt,
    aggregateRevision: "5",
    commandId: "command_t01",
    method: "turn.interrupt",
  } as const;
  const cli = makeTestCli(
    makeDependencies({
      interruptTurn: (input) => {
        interruptInput = input;
        return Effect.succeed({
          ok: true,
          value: {
            delivery: "new",
            method: "turn.interrupt",
            receipt: interruptReceipt,
            turn: interruptedTurn,
          },
        });
      },
      sendTurn: (input) => {
        sendInput = input;
        return Effect.succeed({
          ok: true,
          value: { delivery: "new", method: "turn.send", receipt, turn },
        });
      },
      showTurn: (turnId) => {
        shownTurnId = turnId;
        return Effect.succeed({
          ok: true,
          value: { method: "turn.show", turn },
        });
      },
    }),
  );
  const sendCapture = createIo();
  const interruptCapture = createIo();
  const interruptJsonCapture = createIo();
  const interruptGeneratedCapture = createIo();
  const showCapture = createIo();
  const showJsonCapture = createIo();
  const showContentCapture = createIo();

  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "send",
        "--session",
        turn.sessionId,
        "--prompt-stdin",
        "--expected-revision",
        "3",
        "--command-id",
        receipt.commandId,
        "--json",
      ],
      "0.0.0",
      sendCapture.io,
    ),
    0,
  );
  assert.deepEqual(sendInput, {
    commandId: receipt.commandId,
    expectedRevision: "3",
    prompt: turn.input.text,
    sessionId: turn.sessionId,
  });
  assert.deepEqual(JSON.parse(sendCapture.stdout.join("")).result.result, {
    delivery: "new",
    receipt,
    revision: "1",
    sessionId: turn.sessionId,
    state: "queued",
    turnId: turn.id,
  });

  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "interrupt",
        turn.id,
        "--expected-session-revision",
        "4",
        "--command-id",
        interruptReceipt.commandId,
      ],
      "0.0.0",
      interruptCapture.io,
    ),
    0,
  );
  assert.deepEqual(interruptInput, {
    commandId: interruptReceipt.commandId,
    expectedRevision: "4",
    turnId: turn.id,
  });
  assert.equal(
    interruptCapture.stdout.join(""),
    "turn:     turn_01\nstate:    interrupted\nrevision: 5\n",
  );

  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "interrupt",
        turn.id,
        "--expected-session-revision",
        "4",
        "--json",
      ],
      "0.0.0",
      interruptJsonCapture.io,
    ),
    0,
  );
  assert.deepEqual(interruptInput, {
    expectedRevision: "4",
    turnId: turn.id,
  });
  const interruptJson = interruptJsonCapture.stdout.join("");
  const interruptCompact = JSON.parse(interruptJson).result.result as {
    readonly delivery: string;
    readonly receipt: typeof interruptReceipt;
    readonly revision: string;
    readonly sessionId: string;
    readonly state: string;
    readonly turnId: string;
  };
  assert.deepEqual(interruptCompact, {
    delivery: "new",
    receipt: interruptReceipt,
    revision: "5",
    sessionId: turn.sessionId,
    state: "interrupted",
    turnId: turn.id,
  });
  assert.deepEqual(Object.keys(interruptCompact).toSorted(), [
    "delivery",
    "receipt",
    "revision",
    "sessionId",
    "state",
    "turnId",
  ]);
  assert.doesNotMatch(
    interruptJson,
    /nativeRequired|phase|runtimeTurnId|threadId|"input"|responseText|tokenUsage/u,
  );
  const interruptJsonBytes = Buffer.byteLength(interruptJson, "utf8");
  assert.ok(interruptJsonBytes < TURN_INTERRUPT_COMPACT_BUDGET_BYTES);
  assert.equal(interruptJsonBytes, TURN_INTERRUPT_AUDIT_TARGET_BYTES);
  assert.equal(
    Math.ceil(interruptJsonBytes / 4),
    TURN_INTERRUPT_AUDIT_TOKEN_ESTIMATE,
  );

  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "interrupt",
        turn.id,
        "--expected-session-revision",
        "4",
      ],
      "0.0.0",
      interruptGeneratedCapture.io,
    ),
    0,
  );
  assert.deepEqual(interruptInput, {
    expectedRevision: "4",
    turnId: turn.id,
  });

  assert.equal(
    await cli(["session", "turn", "show", turn.id], "0.0.0", showCapture.io),
    0,
  );
  assert.equal(shownTurnId, turn.id);
  assert.equal(
    showCapture.stdout.join(""),
    "turn:     turn_01\nstate:    queued\nrevision: 1\nsession:  session_01\n",
  );

  assert.equal(
    await cli(
      ["session", "turn", "show", turn.id, "--json"],
      "0.0.0",
      showJsonCapture.io,
    ),
    0,
  );
  assert.deepEqual(JSON.parse(showJsonCapture.stdout.join("")).result.result, {
    contentIncluded: false,
    method: "turn.show",
    turn: {
      id: turn.id,
      inputBytes: 23,
      revision: "1",
      sessionId: turn.sessionId,
      sessionRevision: "4",
      state: "queued",
    },
  });
  assert.ok(Buffer.byteLength(showJsonCapture.stdout.join(""), "utf8") < 512);

  assert.equal(
    await cli(
      ["session", "turn", "show", turn.id, "--include-content", "--json"],
      "0.0.0",
      showContentCapture.io,
    ),
    0,
  );
  assert.deepEqual(
    JSON.parse(showContentCapture.stdout.join("")).result.result,
    {
      contentIncluded: true,
      method: "turn.show",
      turn,
    },
  );
});

void test("routes ordinary turn commands to the node boundary", async () => {
  let stdinCalls = 0;
  let sdkCalls = 0;
  const dependencies = makeDependencies({
    interruptTurn: () => {
      sdkCalls += 1;
      return unexpected();
    },
    sendTurn: () => {
      sdkCalls += 1;
      return unexpected();
    },
    showTurn: () => {
      sdkCalls += 1;
      return unexpected();
    },
  });
  const cli = makeTestCli(dependencies);
  const capture = createIo();
  const io: CliIo = {
    ...capture.io,
    stdin: () =>
      Effect.sync(() => {
        stdinCalls += 1;
        return "This must not be read.";
      }),
  };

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
        "1",
        "--json",
      ],
      "0.0.0",
      io,
    ),
    70,
  );
  assert.equal(
    await cli(["session", "turn", "show", "turn_01", "--json"], "0.0.0", io),
    70,
  );
  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "interrupt",
        "turn_01",
        "--expected-session-revision",
        "1",
        "--json",
      ],
      "0.0.0",
      io,
    ),
    70,
  );
  assert.equal(stdinCalls, 1);
  assert.equal(sdkCalls, 3);

  const helpCapture = createIo();
  assert.equal(await cli(["help", "--json"], "0.0.0", helpCapture.io), 0);
  const help = JSON.parse(helpCapture.stdout.join("")) as {
    readonly result: {
      readonly commands: readonly {
        readonly children?: readonly { readonly name: string }[];
        readonly name: string;
      }[];
    };
  };
  assert.equal(
    help.result.commands
      .find((command) => command.name === "session")
      ?.children?.some((child) => child.name === "turn"),
    true,
  );
});
