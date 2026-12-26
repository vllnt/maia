import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { makeTestCli } from "../../../testing/cli.js";
import {
  exactReference,
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedCall,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../../../testing/scripted-node.js";

const steeredAt = "2026-11-19T10:00:00.000Z";
const DIGEST = "d".repeat(64);
const PROOF = "p".repeat(43);
const VALID_UNTIL = "2026-11-19T10:00:30.000Z";
const PROMPT = "Use the other API.";

const turnOf = (id: string, state: string, sessionRevision: string) => ({
  createdAt: steeredAt,
  id,
  input: { text: PROMPT, type: "text" },
  revision: "2",
  schemaVersion: 1,
  sessionId: "session_1",
  sessionRevision,
  state,
  updatedAt: steeredAt,
});

const fieldOf = (value: unknown, name: string): unknown =>
  Reflect.get(new Object(value), name);

/** The preview a Node answers: the steer echoed with the path, the digest, the proof and the expiry. */
const previewOf = (parameters: unknown, path = "interrupt-restart") => ({
  commandId: fieldOf(parameters, "commandId"),
  expectedRevision: fieldOf(parameters, "expectedRevision"),
  input: fieldOf(parameters, "input"),
  inputDigest: DIGEST,
  method: "turn.steer.preview",
  path,
  proof: PROOF,
  turnId: fieldOf(parameters, "turnId"),
  validUntil: VALID_UNTIL,
});

const confirmedOf = (parameters: unknown) => ({
  delivery: "new",
  method: "turn.steer.confirm",
  path: "interrupt-restart",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "5",
    commandId: fieldOf(parameters, "commandId"),
    createdAt: steeredAt,
    eventCursor: "9",
    method: "turn.send",
    receiptId: "receipt_steer",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "turn_2", type: "turn" },
    updatedAt: steeredAt,
  },
  source: turnOf("turn_1", "interrupted", "5"),
  turn: turnOf("turn_2", "queued", "5"),
});

const REFUSAL = {
  error: {
    code: "command_not_implemented",
    message:
      "The test-quiet executor cannot steer: it declares no steer and no interrupt for the interrupt-restart fallback on this node.",
    retryable: false,
  },
  ok: false,
} as const;

type Script = {
  readonly input?: string;
  readonly path?: string;
  readonly refuse?: "confirm" | "preview";
};

const runSteer = async (argv: readonly string[], script: Script = {}) => {
  const log: (readonly [string, unknown])[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const answer = (payload: unknown): ScriptedAnswer => {
    const exact = exactReference(payload);
    if (exact !== undefined) return exact;
    const method = String(fieldOf(payload, "method"));
    const parameters = fieldOf(payload, "parameters");
    log.push([method, parameters]);
    if (script.refuse === "preview" && method.endsWith("preview"))
      return REFUSAL;
    if (script.refuse === "confirm" && method.endsWith("confirm"))
      return REFUSAL;
    return {
      ok: true,
      result: method.endsWith("preview")
        ? previewOf(parameters, script.path)
        : confirmedOf(parameters),
    };
  };
  const code = await makeTestCli(
    scriptedDependencies(
      scriptedConnector(scriptedConnection(scriptedTransport(answer))),
      { ...NO_REMOTE_NODES, call: scriptedCall(answer) },
    ),
  )(argv, "0.0.0", {
    stderr: (text) => stderr.push(text),
    stdin: () => Effect.succeed(script.input ?? PROMPT),
    stdout: (text) => stdout.push(text),
  });
  return { code, log, stderr: stderr.join(""), stdout: stdout.join("") };
};

const STEER = [
  "session",
  "turn",
  "steer",
  "turn_1",
  "--expected-session-revision",
  "4",
  "--command-id",
  "steer_1",
];
const PREVIEW_PARAMETERS = {
  commandId: "steer_1",
  expectedRevision: "4",
  input: { text: PROMPT, type: "text" },
  turnId: "turn_1",
};
const CONFIRM_PARAMETERS = {
  ...PREVIEW_PARAMETERS,
  inputDigest: DIGEST,
  proof: PROOF,
  validUntil: VALID_UNTIL,
};
const loggedMethods = (log: readonly (readonly [string, unknown])[]) =>
  log.map(([step]) => step);

/** The preview a person pipes to `--confirm-stdin`: the `--json --dry-run` output. */
const previewed = async () => {
  const { stdout } = await runSteer([
    "--json",
    ...STEER,
    "--prompt-stdin",
    "--dry-run",
  ]);
  return stdout;
};

void test("--dry-run previews the steer, names the path and its cost, confirms nothing and keeps the proof out of text", async () => {
  const json = await runSteer([
    "--json",
    ...STEER,
    "--prompt-stdin",
    "--dry-run",
  ]);
  assert.equal(json.code, 0);
  assert.deepEqual(json.log, [["turn.steer.preview", PREVIEW_PARAMETERS]]);
  assert.deepEqual(JSON.parse(json.stdout).result, {
    command: "turn.steer.preview",
    result: previewOf(PREVIEW_PARAMETERS),
  });
  const text = await runSteer([...STEER, "--prompt-stdin", "--dry-run"]);
  assert.equal(text.code, 0);
  assert.match(text.stdout, /^path: +interrupt-restart$/mu);
  assert.match(text.stdout, /^effect: .*discards its in-flight work/mu);
  assert.match(text.stdout, /^revision: +4$/mu);
  assert.equal(text.stdout.includes(PROOF), false);
  assert.deepEqual(loggedMethods(text.log), ["turn.steer.preview"]);
});

void test("--yes previews, then confirms with what the preview returned, and a person sees the path and what became of the source turn", async () => {
  const confirmed = await runSteer([...STEER, "--prompt-stdin", "--yes"]);
  assert.equal(confirmed.code, 0);
  assert.deepEqual(confirmed.log, [
    ["turn.steer.preview", PREVIEW_PARAMETERS],
    ["turn.steer.confirm", CONFIRM_PARAMETERS],
  ]);
  assert.match(confirmed.stdout, /^path: +interrupt-restart$/mu);
  assert.match(confirmed.stdout, /^source: +turn_1 interrupted$/mu);
  const json = await runSteer(["--json", ...STEER, "--prompt-stdin", "--yes"]);
  assert.deepEqual(JSON.parse(json.stdout).result, {
    command: "turn.steer.confirm",
    result: {
      delivery: "new",
      path: "interrupt-restart",
      receipt: confirmedOf(PREVIEW_PARAMETERS).receipt,
      revision: "2",
      sessionId: "session_1",
      sourceState: "interrupted",
      sourceTurnId: "turn_1",
      state: "queued",
      turnId: "turn_2",
    },
  });
});

void test("a piped preview confirms the steer it describes and sends no preview of its own", async () => {
  const confirmed = await runSteer(
    ["--json", "session", "turn", "steer", "--confirm-stdin"],
    {
      input: await previewed(),
    },
  );
  assert.equal(confirmed.code, 0);
  assert.deepEqual(confirmed.log, [["turn.steer.confirm", CONFIRM_PARAMETERS]]);
  assert.equal(
    JSON.parse(confirmed.stdout).result.command,
    "turn.steer.confirm",
  );
});

void test("a refused steer names the executor and the capability it lacks, and nothing follows", async () => {
  const atPreview = await runSteer([...STEER, "--prompt-stdin", "--yes"], {
    refuse: "preview",
  });
  const atConfirm = await runSteer(
    ["session", "turn", "steer", "--confirm-stdin"],
    {
      input: await previewed(),
      refuse: "confirm",
    },
  );
  [atPreview, atConfirm].forEach(({ code, log, stderr }) => {
    assert.equal(code, 64);
    assert.match(stderr, /The test-quiet executor cannot steer/u);
    assert.match(stderr, /no interrupt/u);
    assert.deepEqual(
      loggedMethods(log).filter(
        (step) =>
          step !== "turn.steer.preview" && step !== "turn.steer.confirm",
      ),
      [],
    );
  });
  assert.deepEqual(loggedMethods(atPreview.log), ["turn.steer.preview"]);
});

void test("turn steer never confirms without a confirmation flag, and never reaches the Node on bad input", async () => {
  const piped = await previewed();
  const runs = await Promise.all([
    runSteer([...STEER, "--prompt-stdin"]),
    runSteer([...STEER, "--dry-run"]),
    runSteer([...STEER, "--yes"]),
    runSteer([...STEER, "--prompt-stdin", "--dry-run", "--yes"]),
    runSteer([...STEER, "--prompt-stdin", "--confirm-stdin"], { input: piped }),
    runSteer(["session", "turn", "steer", "turn_1", "--prompt-stdin", "--yes"]),
    runSteer([
      "session",
      "turn",
      "steer",
      "--prompt-stdin",
      "--yes",
      "--expected-session-revision",
      "4",
    ]),
    runSteer(["session", "turn", "steer", "turn_1", "--confirm-stdin"], {
      input: piped,
    }),
    runSteer(
      [
        "session",
        "turn",
        "steer",
        "--expected-session-revision",
        "4",
        "--confirm-stdin",
      ],
      { input: piped },
    ),
    runSteer(["session", "turn", "steer", "--confirm-stdin"], { input: "{}" }),
  ]);
  assert.deepEqual(
    runs.map(({ code, log }) => [code, log]),
    runs.map(() => [64, []]),
  );
  assert.match(runs[0]?.stderr ?? "", /--prompt-stdin --dry-run/u);
  assert.match(runs[1]?.stderr ?? "", /--prompt-stdin/u);
  assert.match(
    runs[4]?.stderr ?? "",
    /Use one of '--prompt-stdin' or '--confirm-stdin'/u,
  );
  assert.match(runs[7]?.stderr ?? "", /give '--confirm-stdin' alone/u);
});
