import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";

import type { CliIo, OutputContext } from "../emit/index.js";
import { CliArgumentError } from "../input/index.js";

import {
  confirmationOf,
  readInputMode,
  readPipedPreview,
  readTwoPhaseMode,
  runTwoPhase,
  type TwoPhaseMode,
} from "./two-phase.js";

const contextOf = (io: Partial<CliIo>, json = false): OutputContext => ({
  io: { stderr: constVoid, stdout: constVoid, ...io },
  json,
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
  assert.equal(readTwoPhaseMode(new Set(["--yes"]), nobody), "yes");
  assert.equal(readTwoPhaseMode(new Set(), contextOf(person("y"))), "prompt");
  assert.throws(
    () => readTwoPhaseMode(new Set(), nobody),
    /No person can confirm here: preview with '--dry-run', then pipe that preview to '--confirm-stdin', or confirm at once with '--yes'\./u,
  );
  assert.throws(
    () => readTwoPhaseMode(new Set(), contextOf(person("y"), true)),
    /No person can confirm here.*'--dry-run'.*'--confirm-stdin'.*'--yes'/u,
  );
  [
    ["--dry-run", "--confirm-stdin"],
    ["--dry-run", "--yes"],
    ["--confirm-stdin", "--yes"],
  ].forEach((flags) => {
    assert.throws(
      () => readTwoPhaseMode(new Set(flags), nobody),
      /Use one of '--confirm-stdin', '--dry-run', '--yes'\./u,
    );
  });
});

void test("an input-stdin leaf previews with --dry-run, confirms with --confirm-stdin and does both with --yes", () => {
  assert.equal(readInputMode(["--input-stdin", "--dry-run"]), "dry-run");
  assert.equal(readInputMode(["--input-stdin", "--yes"]), "yes");
  assert.equal(readInputMode(["--confirm-stdin"]), "confirm-stdin");
  [
    [],
    ["--yes"],
    ["--dry-run"],
    ["--input-stdin"],
    ["--input-stdin", "--confirm-stdin"],
    ["--input-stdin", "--dry-run", "--yes"],
  ].forEach((tokens) => {
    assert.throws(() => readInputMode(tokens), CliArgumentError);
  });
  assert.throws(
    () => readInputMode(["--input-stdin"]),
    /'--input-stdin --dry-run'.*'--confirm-stdin'.*'--input-stdin --yes'/u,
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

/** Runs a two-phase leaf in `mode`, where a person at the terminal answers `answer`. */
const confirmAtTerminal = (answer: string, mode: TwoPhaseMode = "prompt") => {
  const asked: string[] = [];
  const errors: string[] = [];
  const confirmed: object[] = [];
  const written: string[] = [];
  const previewed: string[] = [];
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
    mode,
    preview: () =>
      Effect.sync(() => {
        previewed.push("preview");
        return { ok: true as const, value: { proof: "p" } };
      }),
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
    previewed,
    written,
  }));
};

void test("--yes previews, then confirms with that preview and asks nobody; --dry-run confirms nothing", async () => {
  const yes = await confirmAtTerminal("no", "yes");
  assert.deepEqual(
    [yes.code, yes.previewed, yes.asked, yes.confirmed, yes.written],
    [0, ["preview"], [], [{ proof: "p" }], ["done"]],
  );
  const dry = await confirmAtTerminal("yes", "dry-run");
  assert.deepEqual(
    [dry.code, dry.previewed, dry.asked, dry.confirmed],
    [0, ["preview"], [], []],
  );
});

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
