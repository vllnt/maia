import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";

import type { CommandContext } from "./context.js";
import type { CliIo } from "./emit/index.js";
import {
  confirmationOf,
  readPipedPreview,
  readTwoPhaseMode,
  runTwoPhase,
} from "./two-phase.js";

const contextOf = (io: Partial<CliIo>, json = false): CommandContext => ({
  dependencies: {} as CommandContext["dependencies"],
  io: { stderr: constVoid, stdout: constVoid, ...io },
  json,
  version: "0.0.0",
});

const person = (answer: string, asked: string[] = []): Partial<CliIo> => ({
  interactive: true,
  prompt: (question) =>
    Effect.sync(() => {
      asked.push(question);
      return answer;
    }),
});

void test("a confirmation flag chooses the mode; without one only a person at a terminal is asked", () => {
  const nobody = contextOf({});
  assert.equal(readTwoPhaseMode(new Set(["--dry-run"]), nobody), "dry-run");
  assert.equal(
    readTwoPhaseMode(new Set(["--confirm-stdin"]), nobody),
    "confirm-stdin",
  );
  assert.equal(readTwoPhaseMode(new Set(["--yes"]), nobody, true), "yes");
  assert.equal(readTwoPhaseMode(new Set(), contextOf(person("y"))), "prompt");
  assert.throws(
    () => readTwoPhaseMode(new Set(), nobody),
    /No person can confirm here: preview with '--dry-run', then pipe that preview to '--confirm-stdin'\./u,
  );
  assert.throws(
    () => readTwoPhaseMode(new Set(), contextOf(person("y"), true)),
    /No person can confirm here/u,
  );
  assert.throws(
    () => readTwoPhaseMode(new Set(["--dry-run", "--confirm-stdin"]), nobody),
    /Use one of '--confirm-stdin', '--dry-run'\./u,
  );
});

void test("a piped preview is the dry-run envelope, its result, or the preview alone", async () => {
  const preview = { inputDigest: "sha256:x", method: "hold.place.preview" };
  const piped = [
    { ok: true, result: { command: "hold.place.preview", result: preview } },
    { command: "hold.place.preview", result: preview },
    preview,
  ];
  const read = await Promise.all(
    piped.map((value) =>
      Effect.runPromise(
        readPipedPreview(
          contextOf({ stdin: () => Effect.succeed(JSON.stringify(value)) }),
        ),
      ),
    ),
  );
  assert.deepEqual(read, [preview, preview, preview]);
  await assert.rejects(
    Effect.runPromise(
      readPipedPreview(contextOf({ stdin: () => Effect.succeed("[1") })),
    ),
    /The piped preview is invalid/u,
  );
  assert.deepEqual(
    confirmationOf(
      {
        actorId: "a",
        commandId: "c",
        expiresAt: "t",
        holdId: "h",
        issuedAt: "t",
        method: "m",
        proof: "p",
      },
      ["holdId"],
    ),
    { commandId: "c", proof: "p" },
  );
});

/** Runs a two-phase leaf at a terminal where the person answers `answer`. */
const confirmAtTerminal = (answer: string) => {
  const asked: string[] = [];
  const errors: string[] = [];
  const confirmed: object[] = [];
  const written: string[] = [];
  const program = runTwoPhase({
    confirm: (preview) =>
      Effect.sync(() => {
        confirmed.push(preview);
        return { ok: true as const, value: "done" };
      }),
    context: contextOf({
      ...person(answer, asked),
      stderr: (text) => errors.push(text),
    }),
    mode: "prompt",
    preview: () => Effect.succeed({ ok: true as const, value: { proof: "p" } }),
    prompt: {
      describe: () => "Place a hold on project_01.\n",
      question: "Place this hold?",
    },
    writeConfirm: (result) => {
      written.push(result.ok ? result.value : "");
      return 0;
    },
    writePreview: () => 0,
  });
  return Effect.runPromise(program).then((code) => ({
    asked,
    code,
    confirmed,
    errors,
    written,
  }));
};

void test("a person confirms what they read; no confirms nothing", async () => {
  const yes = await confirmAtTerminal("yes");
  assert.deepEqual(
    [yes.code, yes.asked, yes.confirmed, yes.written],
    [0, ["Place this hold? [y/N] "], [{ proof: "p" }], ["done"]],
  );
  assert.equal(yes.errors[0], "Place a hold on project_01.\n");
  const no = await confirmAtTerminal("");
  assert.deepEqual([no.code, no.confirmed], [1, []]);
  assert.match(no.errors.join(""), /Cancelled; nothing changed\./u);
});
