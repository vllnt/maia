import assert from "node:assert/strict";
import test from "node:test";

import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";

import { makeCli } from "../index.js";
import { testEnvironment } from "../testing/cli.js";

import {
  applied,
  captureOutput,
  dependenciesFor,
  exitedWith,
  failure,
  makeRecorder,
  preview,
  receiptHolding,
  type Script,
  storedReceiptResult,
  storedResult,
  unknownOutcome,
} from "./testing/script.js";

const BOOTSTRAP = [
  "node",
  "bootstrap",
  "--owner-name",
  "Ada",
  "--workspace-name",
  "Ada's Workspace",
  "--command-id",
  "command_boot",
];

const FRAME = `{"commandId":"command_boot","inputDigest":"${preview.inputDigest}","nodeEpoch":"epoch_a","previewId":"preview_a"}`;

const PREVIEW_INPUT = {
  commandId: "command_boot",
  expectedBootstrapRevision: "0",
  ownerDisplayName: "Ada",
  schemaVersion: 1,
  workspaceName: "Ada's Workspace",
};

const APPLY_INPUT = {
  ...PREVIEW_INPUT,
  inputDigest: preview.inputDigest,
  previewId: "preview_a",
};

const echoedApply = (commandId: string) => ({
  ...applied,
  commandId,
  receipt: { ...applied.receipt, commandId },
});

type Options = {
  readonly interactive?: boolean;
  readonly json?: boolean;
  readonly script?: Script;
  readonly tokens?: readonly string[];
};

const invoke = (options: Options = {}) => {
  const recorder = makeRecorder();
  const output = captureOutput(options.interactive ?? true);
  const cli = makeCli(dependenciesFor(recorder, options.script));
  const arguments_ = [
    ...(options.json === false ? [] : ["--json"]),
    "--profile",
    "work",
    ...(options.tokens ?? BOOTSTRAP),
  ];
  const run = cli(arguments_, "0.0.0", output.io).pipe(
    Effect.provide(testEnvironment([])),
  );
  return { output, recorder, run };
};

const exitOf = (options?: Options) => {
  const call = invoke(options);
  return Effect.runPromise(call.run).then((code) => ({ ...call, code }));
};

const timed = (options: Options, duration: Duration.Input) => {
  const call = invoke(options);
  const program = Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(call.run);
    yield* TestClock.adjust(duration);
    return yield* Fiber.join(fiber);
  }).pipe(Effect.provide(TestClock.layer()));
  return Effect.runPromise(program).then((code) => ({ ...call, code }));
};

const errorOf = (stderr: readonly string[]) => {
  const parsed: unknown = JSON.parse(stderr.join(""));
  assert.ok(typeof parsed === "object" && parsed !== null);
  assert.ok("error" in parsed);
  const { error } = parsed;
  assert.ok(typeof error === "object" && error !== null);
  assert.ok("code" in error && "message" in error);
  return {
    code: String(error.code),
    hasRecovery: "recovery" in parsed,
    message: String(error.message),
    recovery: Reflect.get(parsed, "recovery"),
  };
};

const assertNothingStarted = (events: readonly string[]) => {
  assert.deepEqual(events, []);
};

const assertNoApproval = (call: Awaited<ReturnType<typeof exitOf>>) => {
  assert.deepEqual(call.recorder.frames, []);
  assert.deepEqual(call.recorder.applies, []);
  assert.deepEqual(call.output.stdout, []);
  assert.equal(call.recorder.events.at(-1), "release");
};

void test("a confirmed bootstrap writes the one frame after the person approves, then applies", async () => {
  const call = await exitOf();
  assert.equal(call.code, 0);
  assert.deepEqual(call.recorder.events, [
    "start:work",
    "preview",
    "ask",
    "frame",
    "apply",
    "release",
  ]);
  assert.deepEqual(call.recorder.previews, [PREVIEW_INPUT]);
  assert.deepEqual(call.recorder.frames, [FRAME]);
  assert.deepEqual(call.recorder.applies, [APPLY_INPUT]);
  assert.deepEqual(call.recorder.receipts, []);
  assert.deepEqual(JSON.parse(call.output.stdout.join("")), {
    ok: true,
    result: { command: "team-workspace.bootstrap.apply", result: applied },
  });
  assert.deepEqual(call.output.stderr, []);
});

void test("the person is asked to type the exact phrase and sees every identity the apply creates", async () => {
  const { recorder } = await exitOf();
  const [request] = recorder.requests;
  assert.equal(recorder.requests.length, 1);
  assert.equal(request?.expected, "YES preview_a");
  const description = request?.description ?? "";
  [
    "profile",
    "work",
    "node_a (epoch epoch_a)",
    '"Ada" as user_a',
    "device_a",
    "client_a",
    '"Ada\'s Workspace" as team_workspace_a',
    "owner",
    "command_boot",
    preview.inputDigest,
    "preview_a",
    preview.expiresAt,
  ].forEach((fragment) => {
    assert.ok(description.includes(fragment), `description lacks ${fragment}`);
  });
});

void test("human output names the created identities and the receipt", async () => {
  const call = await exitOf({ json: false });
  assert.equal(call.code, 0);
  assert.equal(
    call.output.stdout.join(""),
    [
      "bootstrapped\tnew",
      "node\tnode_a",
      "owner\tuser_a",
      "device\tdevice_a",
      "client\tclient_a",
      "team workspace\tteam_workspace_a",
      "role\towner",
      "receipt\treceipt_a",
      "",
    ].join("\n"),
  );
  assert.deepEqual(call.output.stderr, []);
});

void test("a generated command ID is shared by the preview, the apply and the frame", async () => {
  const call = await exitOf({
    script: {
      applies: [(input) => ({ ok: true, value: echoedApply(input.commandId) })],
      previews: [
        (input) => ({
          ok: true,
          value: { ...preview, commandId: input.commandId },
        }),
      ],
    },
    tokens: [
      "node",
      "bootstrap",
      "--owner-name",
      "Ada",
      "--workspace-name",
      "Team",
    ],
  });
  assert.equal(call.code, 0);
  const commandId = call.recorder.previews[0]?.commandId ?? "";
  assert.match(commandId, /^command_/u);
  assert.notEqual(commandId, "command_boot");
  assert.equal(call.recorder.applies[0]?.commandId, commandId);
  assert.deepEqual(call.recorder.frames, [
    FRAME.replace("command_boot", commandId),
  ]);
});

void test("a missing profile starts nothing", async () => {
  const recorder = makeRecorder();
  const output = captureOutput();
  const code = await Effect.runPromise(
    makeCli(dependenciesFor(recorder))(
      ["--json", ...BOOTSTRAP],
      "0.0.0",
      output.io,
    ).pipe(Effect.provide(testEnvironment([]))),
  );
  assert.equal(code, 64);
  assert.match(errorOf(output.stderr).message, /--profile/u);
  assertNothingStarted(recorder.events);
});

void test("a missing name, a stray argument or an invalid name starts nothing", async () => {
  const cases = [
    ["node", "bootstrap", "--workspace-name", "Team"],
    ["node", "bootstrap", "--owner-name", "Ada"],
    [...BOOTSTRAP, "extra"],
    [...BOOTSTRAP.slice(0, 3), "x".repeat(161), ...BOOTSTRAP.slice(4)],
    [...BOOTSTRAP.slice(0, 3), " Ada", ...BOOTSTRAP.slice(4)],
    [...BOOTSTRAP.slice(0, 3), "Ada\u0007", ...BOOTSTRAP.slice(4)],
    [...BOOTSTRAP.slice(0, -1), "not a protocol id"],
  ];
  await Promise.all(
    cases.map(async (tokens) => {
      const call = await exitOf({ tokens });
      assert.equal(call.code, 64, tokens.join(" "));
      assertNothingStarted(call.recorder.events);
    }),
  );
});

void test("a command without a terminal session is refused before anything starts", async () => {
  const noTerminal = await exitOf({ interactive: false });
  assert.equal(noTerminal.code, 64);
  assert.match(errorOf(noTerminal.output.stderr).message, /terminal/u);
  assertNothingStarted(noTerminal.recorder.events);

  const noInput = await exitOf({ tokens: ["--no-input", ...BOOTSTRAP] });
  assert.equal(noInput.code, 64);
  assertNothingStarted(noInput.recorder.events);
});

void test("a remote Node cannot be bootstrapped", async () => {
  const call = await exitOf({ tokens: ["--node", "edge", ...BOOTSTRAP] });
  assert.equal(call.code, 64);
  assert.match(errorOf(call.output.stderr).message, /--node/u);
  assertNothingStarted(call.recorder.events);
});

void test("a failed preview never asks, sends or applies, and stops the Node", async () => {
  const call = await exitOf({
    script: { previews: [failure("bootstrap_already_completed")] },
  });
  assert.equal(call.code, 70);
  assert.equal(errorOf(call.output.stderr).code, "bootstrap_already_completed");
  assert.deepEqual(call.recorder.events, ["start:work", "preview", "release"]);
});

void test("a Node that is not ready yet is previewed again until it answers", async () => {
  const unavailable = failure<typeof preview>("node_unavailable");
  const call = await timed(
    {
      script: {
        previews: [unavailable, unavailable, { ok: true, value: preview }],
      },
    },
    "1 second",
  );
  assert.equal(call.code, 0);
  assert.equal(call.recorder.previews.length, 3);
  assert.deepEqual(call.recorder.previews[2], PREVIEW_INPUT);
  assert.equal(call.recorder.frames.length, 1);
});

void test("a Node that never becomes ready is reported after 30 seconds", async () => {
  const call = await timed(
    { script: { previews: [failure("node_unavailable")] } },
    "31 seconds",
  );
  assert.equal(call.code, 69);
  assert.match(errorOf(call.output.stderr).message, /did not become ready/u);
  assertNoApproval(call);
  assert.deepEqual(call.recorder.requests, []);
});

void test("declining changes nothing and sends no frame", async () => {
  const call = await exitOf({ script: { ask: Effect.succeed("declined") } });
  assert.equal(call.code, 1);
  assert.deepEqual(call.output.stderr, ["Cancelled; nothing changed.\n"]);
  assertNoApproval(call);
});

void test("without a controlling terminal nothing is sent or applied", async () => {
  const call = await exitOf({ script: { ask: Effect.succeed("unavailable") } });
  assert.equal(call.code, 64);
  assert.match(errorOf(call.output.stderr).message, /No controlling terminal/u);
  assertNoApproval(call);
});

void test("an unanswered prompt expires with the preview and sends no frame", async () => {
  const call = await timed({ script: { ask: Effect.never } }, "121 seconds");
  assert.equal(call.code, 70);
  assert.equal(errorOf(call.output.stderr).code, "bootstrap_preview_expired");
  assertNoApproval(call);
});

void test("a Node error on apply is reported without a retry or a receipt lookup", async () => {
  const call = await exitOf({
    script: { applies: [failure("bootstrap_confirmation_invalid")] },
  });
  assert.equal(call.code, 70);
  assert.equal(
    errorOf(call.output.stderr).code,
    "bootstrap_confirmation_invalid",
  );
  assert.equal(call.recorder.applies.length, 1);
  assert.deepEqual(call.recorder.receipts, []);
  assert.equal(call.recorder.events.at(-1), "release");
});

void test("an unknown outcome is recovered from the stored receipt without a second apply", async () => {
  const call = await exitOf({
    script: { applies: [unknownOutcome], receipt: storedReceiptResult },
  });
  assert.equal(call.code, 0);
  assert.equal(call.recorder.applies.length, 1);
  assert.deepEqual(call.recorder.receipts, ["command_boot"]);
  assert.deepEqual(JSON.parse(call.output.stdout.join("")), {
    ok: true,
    result: { command: "team-workspace.bootstrap.apply", result: applied },
  });
});

void test("an unknown outcome with no receipt retries the identical apply once", async () => {
  const call = await exitOf({
    script: {
      applies: [unknownOutcome, { ok: true, value: applied }],
    },
  });
  assert.equal(call.code, 0);
  assert.deepEqual(call.recorder.applies, [APPLY_INPUT, APPLY_INPUT]);
  assert.deepEqual(call.recorder.receipts, ["command_boot"]);
  assert.equal(call.recorder.frames.length, 1);
});

void test("a retry that finds the Node already owned without a receipt is an integrity failure", async () => {
  const call = await exitOf({
    script: {
      applies: [unknownOutcome, failure("bootstrap_already_completed")],
    },
  });
  assert.equal(call.code, 70);
  assert.equal(errorOf(call.output.stderr).code, "bootstrap_integrity_failed");
  assert.equal(call.recorder.applies.length, 2);
});

void test("a retry that is unknown again stops at exit 76 with the recovery command", async () => {
  const call = await exitOf({
    script: { applies: [unknownOutcome, unknownOutcome] },
  });
  assert.equal(call.code, 76);
  assert.equal(call.recorder.applies.length, 2);
  assert.equal(call.recorder.receipts.length, 1);
  assert.deepEqual(errorOf(call.output.stderr).recovery, {
    commandId: "command_boot",
    profile: "work",
  });
});

const assertRetryKeepsUnknown = async (code: string) => {
  const call = await exitOf({
    script: { applies: [unknownOutcome, failure(code)] },
  });
  assert.equal(call.code, 76);
  assert.equal(call.recorder.applies.length, 2);
  assert.equal(call.recorder.receipts.length, 1);
  const error = errorOf(call.output.stderr);
  assert.equal(error.code, "outcome_unknown");
  assert.deepEqual(error.recovery, {
    commandId: "command_boot",
    profile: "work",
  });
  assert.equal(call.recorder.events.at(-1), "release");
};

void test("a recovery retry that ends saturated keeps the unknown outcome and its recovery command", async () => {
  await assertRetryKeepsUnknown("saturated");
});

void test("a recovery retry that finds the Node unavailable keeps the unknown outcome and its recovery command", async () => {
  await assertRetryKeepsUnknown("node_unavailable");
});

void test("a recovery retry that exceeds its deadline keeps the unknown outcome and its recovery command", async () => {
  await assertRetryKeepsUnknown("deadline_exceeded");
});

void test("a recovery retry that fails with an unrecognised code keeps the unknown outcome and its recovery command", async () => {
  await assertRetryKeepsUnknown("unrecognised_failure");
});

void test("a recovery retry the Node refuses with a definite answer replaces the unknown outcome", async () => {
  const codes = [
    "bootstrap_authority_unavailable",
    "bootstrap_binding_mismatch",
    "bootstrap_confirmation_required",
    "bootstrap_preview_expired",
  ];
  await Promise.all(
    codes.map(async (code) => {
      const call = await exitOf({
        script: { applies: [unknownOutcome, failure(code)] },
      });
      assert.equal(call.code, 70);
      const error = errorOf(call.output.stderr);
      assert.equal(error.code, code);
      assert.equal(error.hasRecovery, false);
      assert.equal(call.recorder.applies.length, 2);
    }),
  );
});

void test("a receipt lookup that fails keeps the unknown outcome and never applies twice", async () => {
  const call = await exitOf({
    json: false,
    script: {
      applies: [unknownOutcome],
      receipt: failure("node_unavailable"),
    },
  });
  assert.equal(call.code, 76);
  assert.equal(call.recorder.applies.length, 1);
  assert.match(
    call.output.stderr.join(""),
    /Outcome unknown\. Start the Node of profile work, then read the receipt:\n {2}maia-node --desktop --profile work\n {2}maia --profile work receipt show command_boot\n/u,
  );
});

void test("a stored receipt that is not this bootstrap's result is an integrity failure", async () => {
  const cases = [
    receiptHolding({ ...storedResult, userId: "user_other" }),
    receiptHolding({ ...storedResult, previewId: "preview_other" }),
    receiptHolding({
      ...storedResult,
      inputDigest: `sha256:${"b".repeat(64)}`,
    }),
    receiptHolding({ ...storedResult, bootstrapRevision: "two" }),
    receiptHolding("not a result"),
    receiptHolding(42),
  ];
  await Promise.all(
    cases.map(async (receipt) => {
      const call = await exitOf({
        script: { applies: [unknownOutcome], receipt },
      });
      assert.equal(call.code, 70);
      assert.equal(
        errorOf(call.output.stderr).code,
        "bootstrap_integrity_failed",
      );
      assert.equal(call.recorder.applies.length, 1);
    }),
  );
});

void test("an apply result that differs from the confirmed preview is never shown as success", async () => {
  const cases = [
    { ...applied, commandId: "command_other" },
    { ...applied, previewId: "preview_other" },
    { ...applied, inputDigest: `sha256:${"c".repeat(64)}` },
    { ...applied, userId: "user_other" },
    { ...applied, deviceId: "device_other" },
    { ...applied, clientId: "client_other" },
    { ...applied, nodeId: "node_other" },
    { ...applied, teamWorkspaceId: "team_workspace_other" },
  ];
  await Promise.all(
    cases.map(async (value) => {
      const call = await exitOf({
        script: { applies: [{ ok: true, value }] },
      });
      assert.equal(call.code, 70);
      assert.equal(
        errorOf(call.output.stderr).code,
        "bootstrap_integrity_failed",
      );
      assert.deepEqual(call.output.stdout, []);
    }),
  );
});

void test("a confirmation channel that fails ends the command before the apply", async () => {
  const call = await exitOf({
    script: { send: exitedWith("The Node closed its confirmation channel.") },
  });
  assert.equal(call.code, 70);
  assert.equal(errorOf(call.output.stderr).code, "bootstrap_channel_invalid");
  assert.deepEqual(call.recorder.applies, []);
  assert.equal(call.recorder.events.at(-1), "release");
});

void test("a Node that exits before the confirmation is unavailable with no recovery to run", async () => {
  const call = await exitOf({
    script: {
      exited: exitedWith("The Node exited with code 1."),
      previews: [Effect.never],
    },
  });
  assert.equal(call.code, 69);
  const error = errorOf(call.output.stderr);
  assert.match(error.message, /exited with code 1/u);
  assert.equal(error.hasRecovery, false);
  assertNoApproval(call);
});

void test("a Node that exits after the confirmation is unavailable with the recovery command", async () => {
  const call = await exitOf({
    script: {
      applies: [Effect.never],
      exitAfterFrame: "The Node exited with code 1.",
    },
  });
  assert.equal(call.code, 69);
  assert.deepEqual(errorOf(call.output.stderr).recovery, {
    commandId: "command_boot",
    profile: "work",
  });
  assert.deepEqual(call.recorder.frames, [FRAME]);
  assert.equal(call.recorder.events.at(-1), "release");
});

void test("a Node that cannot start is unavailable and nothing is previewed", async () => {
  const recorder = makeRecorder();
  const output = captureOutput();
  const dependencies = dependenciesFor(recorder);
  const code = await Effect.runPromise(
    makeCli((profile) => ({
      ...dependencies(profile),
      startBootstrapNode: () => exitedWith("The Node could not be started."),
    }))(["--json", "--profile", "work", ...BOOTSTRAP], "0.0.0", output.io).pipe(
      Effect.provide(testEnvironment([])),
    ),
  );
  assert.equal(code, 69);
  assert.equal(errorOf(output.stderr).code, "node_unavailable");
  assert.deepEqual(recorder.events, []);
});
