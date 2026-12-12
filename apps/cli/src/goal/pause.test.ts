import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { type CliIo, makeCli } from "../index.js";
import {
  exactReference,
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedCall,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

const at = "2026-11-27T10:00:00.000Z";
const digest = `sha256:${"a".repeat(64)}`;
/** A goal with no budget: the JSON `null` the Node sends. */
const NONE: unknown = JSON.parse("null");
const goal = {
  budget: NONE,
  digest,
  dod: [],
  revision: "3",
  sessionId: "session_1",
  setAt: at,
  state: "active",
  text: "Ship the slice.",
  version: 1,
} as const;
const turns = [{ sessionId: "session_2", turnId: "turn_running" }] as const;
const change = {
  commandId: "command_pause",
  expectedRevision: "3",
  sessionId: "session_1",
} as const;
const confirmation = {
  ...change,
  inputDigest: "d".repeat(64),
  proof: "p".repeat(43),
  validUntil: "2026-11-27T10:00:30.000Z",
} as const;
const previewed = {
  ...confirmation,
  goal,
  method: "session.pause.preview",
  turns,
} as const;
const confirmed = {
  commandId: "command_pause",
  delivery: "new",
  expectedRevision: "3",
  goal: { ...goal, pausedBy: "command_pause", revision: "4", state: "paused" },
  interrupted: turns,
  method: "session.pause.confirm",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "4",
    commandId: "command_pause",
    createdAt: at,
    eventCursor: "9",
    method: "session.pause.confirm",
    receiptId: "receipt_pause",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "session_1", type: "session-goal" },
    updatedAt: at,
  },
} as const;
const PAUSE = [
  "session",
  "pause",
  "session_1",
  "--expected-revision",
  "3",
  "--command-id",
  "command_pause",
] as const;

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

/** Like the Node, a pause preview answers with the command ID of its request. */
const echoCommand = (
  payload: unknown,
  scripted: ScriptedAnswer | undefined,
): ScriptedAnswer | undefined =>
  scripted?.ok === true && field(payload, "method") === "session.pause.preview"
    ? {
        ok: true,
        result: {
          ...previewed,
          commandId: field(field(payload, "parameters"), "commandId"),
        },
      }
    : scripted;

/**
 * The CLI over one scripted Node that resolves each reference as given, answers
 * the rest by method and records each request but the lookups; stdin is `input`
 * as JSON. A method in `later` answers from there after its first answer.
 */
const fixture = (
  first: ReadonlyMap<string, ScriptedAnswer>,
  input: unknown = previewed,
  later: ReadonlyMap<string, ScriptedAnswer> = new Map(),
) => {
  const answered = new Set<string>();
  const scripted = {
    get: (method: string): ScriptedAnswer | undefined => {
      const answer = (answered.has(method) ? later : first).get(method);
      answered.add(method);
      return answer ?? first.get(method);
    },
  };
  const seen: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    stdin: () => Effect.succeed(JSON.stringify(input)),
    stdout: (text) => {
      stdout.push(text);
    },
  };
  const answer = (payload: unknown): ScriptedAnswer =>
    exactReference(payload) ??
    echoCommand(payload, scripted.get(String(field(payload, "method")))) ?? {
      error: {
        code: "command_not_implemented",
        message: "Not scripted.",
        retryable: false,
      },
      ok: false,
    };
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(scriptedConnection(scriptedTransport(answer, seen))),
      { ...NO_REMOTE_NODES, call: scriptedCall(answer, seen) },
    ),
  );
  return {
    requests: () =>
      seen.filter(
        (request) => field(request, "method") !== "reference.resolve",
      ),
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
    stderr: () => stderr.join(""),
    stdout: () => stdout.join(""),
  };
};

/** The Node's answer to a read of the Session's goal; `shownGoal` is the goal or the JSON `null`. */
const shownAs = (shownGoal: unknown): ScriptedAnswer => ({
  ok: true,
  result: {
    goal: shownGoal,
    method: "goal.show",
    revision: field(shownGoal, "revision") ?? NONE,
    sessionId: "session_1",
  },
});
const shown = (revision: string): ScriptedAnswer =>
  shownAs({ ...goal, revision });

const answers: ReadonlyMap<string, ScriptedAnswer> = new Map([
  ["goal.show", shown("3")],
  ["session.pause.confirm", { ok: true, result: confirmed }],
  ["session.pause.preview", { ok: true, result: previewed }],
]);

const READ = { method: "goal.show", parameters: { sessionId: "session_1" } };
const PREVIEW = { method: "session.pause.preview", parameters: change };
/** A pause that names no revision: the command reads the goal's. */
const PAUSE_UNNAMED = ["session", "pause", "session_1"] as const;

/** The Node's refusal of a preview: the same code for a goal that moved and for one that cannot pause. */
const refusedPreview = (message: string): [string, ScriptedAnswer] => [
  "session.pause.preview",
  { error: { code: "storage_conflict", message, retryable: true }, ok: false },
];

void test("session pause without --expected-revision reads the goal's revision before its preview", async () => {
  const output = fixture(answers);
  assert.equal(
    await output.run([...PAUSE_UNNAMED, "--dry-run"]),
    0,
    output.stderr(),
  );
  const [read, preview] = output.requests();
  assert.deepEqual(read, READ);
  assert.equal(field(field(preview, "parameters"), "expectedRevision"), "3");
  assert.equal(output.requests().length, 2);
});

void test("session pause whose goal moves between the read and the preview names the command to run again", async () => {
  const output = fixture(
    new Map([...answers, refusedPreview("The Session goal changed.")]),
    previewed,
    new Map([["goal.show", shown("4")]]),
  );
  assert.equal(await output.run([...PAUSE_UNNAMED, "--yes"]), 75);
  assert.equal(
    output.stderr(),
    "maia: The revision changed after this command read it (3, now 4). Run 'maia session pause session_1' again.\n",
  );
  assert.deepEqual(
    output.requests().map((request) => field(request, "method")),
    ["goal.show", "session.pause.preview", "goal.show"],
  );
});

void test("session pause keeps the Node's message for a conflict that left the revision unchanged", async () => {
  const output = fixture(
    new Map([...answers, refusedPreview("The goal cannot move to paused.")]),
  );
  assert.equal(await output.run([...PAUSE_UNNAMED, "--yes"]), 75);
  assert.equal(output.stderr(), "maia: The goal cannot move to paused.\n");
});

void test("session pause of a Session without a goal says so and previews nothing", async () => {
  const output = fixture(new Map([...answers, ["goal.show", shownAs(NONE)]]));
  assert.notEqual(await output.run([...PAUSE_UNNAMED, "--yes"]), 0);
  assert.equal(output.stderr(), "maia: The Session has no goal.\n");
  assert.deepEqual(output.requests(), [READ]);
});

void test("session pause at a named revision reads nothing", async () => {
  const output = fixture(answers);
  assert.equal(await output.run([...PAUSE, "--dry-run"]), 0, output.stderr());
  assert.deepEqual(output.requests(), [PREVIEW]);
});

void test("session pause --dry-run previews the goal and the turns it would stop, and pauses nothing", async () => {
  const output = fixture(answers);
  assert.equal(await output.run([...PAUSE, "--dry-run"]), 0, output.stderr());
  assert.deepEqual(output.requests(), [
    { method: "session.pause.preview", parameters: change },
  ]);
  assert.match(output.stdout(), /^Goal: +active -> paused$/mu);
  assert.match(output.stdout(), /^Interrupts: +turn_running \(session_2\)$/mu);
  assert.equal(output.stdout().includes(confirmation.proof), false);
});

void test("session pause --yes confirms the preview it read under its own receipt", async () => {
  const output = fixture(answers);
  assert.equal(
    await output.run(["--json", ...PAUSE, "--yes"]),
    0,
    output.stderr(),
  );
  assert.deepEqual(output.requests(), [
    { method: "session.pause.preview", parameters: change },
    { method: "session.pause.confirm", parameters: confirmation },
  ]);
  assert.deepEqual(JSON.parse(output.stdout()), {
    ok: true,
    result: { command: "session.pause.confirm", result: confirmed },
  });
});

void test("session pause --confirm-stdin confirms a piped preview without a second preview", async () => {
  const output = fixture(answers);
  assert.equal(
    await output.run(["session", "pause", "--confirm-stdin"]),
    0,
    output.stderr(),
  );
  assert.deepEqual(output.requests(), [
    { method: "session.pause.confirm", parameters: confirmation },
  ]);
  assert.match(output.stdout(), /^Receipt: +receipt_pause$/mu);
  assert.match(output.stdout(), /^Goal: +paused$/mu);
});

void test("session pause reports the Node's refusal of a stale revision and confirms nothing", async () => {
  const output = fixture(
    new Map([
      ...answers,
      [
        "session.pause.preview",
        {
          error: {
            code: "storage_conflict",
            message: "The Session goal changed since the expected revision.",
            retryable: true,
          },
          ok: false,
        },
      ],
    ]),
  );
  assert.equal(await output.run(["--json", ...PAUSE, "--yes"]), 75);
  assert.match(output.stderr(), /changed since the expected revision/u);
  assert.equal(output.requests().length, 1);
});

void test("session pause refuses bad input before any request", async () => {
  const output = fixture(answers);
  const codes = await Promise.all(
    [
      ["session", "pause", "session_1", "--command-id", "pause-1", "--yes"],
      ["session", "pause", "--expected-revision", "3", "--yes"],
      [...PAUSE, "extra", "--yes"],
      [...PAUSE, "--confirm-stdin"],
      ["session", "pause", "session_1", "--expected-revision", "x", "--yes"],
    ].map((argv) => output.run(argv)),
  );
  assert.deepEqual(
    codes,
    codes.map(() => 64),
  );
  assert.deepEqual(output.requests(), []);
});
