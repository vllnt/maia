import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { makeTestCli } from "../../testing/cli.js";
import {
  absentNodeConnector,
  exactReference,
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedCall,
  scriptedDependencies,
} from "../../testing/scripted-node.js";

const AT = "2026-11-25T10:00:00.000Z";
const DIGEST = "d".repeat(64);
const PROOF = "p".repeat(43);
const VALID_UNTIL = "2026-11-25T10:00:30.000Z";

const field = (value: unknown, name: string): unknown =>
  Reflect.get(new Object(value), name);

/** The executor's table: one command of each class. */
const DECLARED = {
  compact: "mutating",
  login: "refused",
  status: "read-only",
} as const;

const refusal = (message: string): ScriptedAnswer => ({
  error: { code: "session_command_refused", message, retryable: false },
  ok: false,
});

/** A Node that previews a declared runnable command and refuses any other by name, as the Node does. */
const answer = (method: string, parameters: unknown): ScriptedAnswer => {
  if (method === "session.command.list")
    return {
      ok: true,
      result: {
        commands: [
          { class: "read-only", name: "status" },
          { class: "mutating", name: "compact" },
          {
            class: "refused",
            name: "login",
            operation: "connection.login.start",
            reason: "login",
          },
          {
            class: "custom",
            description: "Reply with the marker",
            name: "p9-marker",
          },
          { class: "custom", name: "plain" },
        ],
        executor: "claude-code",
        harnessVersion: "2.1.302",
        method,
        sessionId: field(parameters, "sessionId"),
        transport: "agent-sdk",
      },
    };
  const command = String(field(parameters, "command"));
  const kind = Object.entries(DECLARED).find(([name]) => name === command)?.[1];
  if (kind === undefined)
    return refusal(
      `The claude-code executor declares no /${command} command at harness version 2.1.302.`,
    );
  if (kind === "refused")
    return refusal(
      `/${command} is refused: it changes login, which Maia owns.`,
    );
  if (method === "session.command.preview")
    return {
      ok: true,
      result: {
        ...(parameters as object),
        class: kind,
        inputDigest: DIGEST,
        method,
        proof: PROOF,
        validUntil: VALID_UNTIL,
      },
    };
  const commandId = String(field(parameters, "commandId"));
  return {
    ok: true,
    result: {
      class: kind,
      delivery: "new",
      method,
      receipt: {
        actorId: "actor_local_user",
        aggregateRevision: "5",
        commandId,
        createdAt: AT,
        eventCursor: "9",
        method: "turn.send",
        receiptId: `receipt_${commandId}`,
        schemaVersion: 1,
        state: "succeeded",
        target: { id: "turn_1", type: "turn" },
        updatedAt: AT,
      },
      turn: {
        createdAt: AT,
        id: "turn_1",
        input: { text: `/${command}`, type: "text" },
        revision: "1",
        schemaVersion: 1,
        sessionId: field(parameters, "sessionId"),
        sessionRevision: "5",
        state: "queued",
        updatedAt: AT,
      },
    },
  };
};

/** The Session a read shows: at revision 4, then at `later` on every read after the first. */
const SESSION = {
  createdAt: AT,
  id: "session_1",
  projectId: "project_1",
  revision: "4",
  schemaVersion: 4,
  state: "running",
  updatedAt: AT,
  workspaceId: "workspace_1",
  workspaceRevision: "1",
} as const;

type Script = {
  readonly input?: string;
  readonly later?: string;
  readonly preview?: ScriptedAnswer;
  readonly prompt?: string;
};

const run = async (argv: readonly string[], script: Script = {}) => {
  const log: (readonly [string, unknown])[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await makeTestCli(
    scriptedDependencies(absentNodeConnector, {
      ...NO_REMOTE_NODES,
      call: scriptedCall((payload) => {
        const exact = exactReference(payload);
        if (exact !== undefined) return exact;
        const method = String(field(payload, "method"));
        const parameters = field(payload, "parameters");
        log.push([method, parameters]);
        return method === "session.command.preview" &&
          script.preview !== undefined
          ? script.preview
          : answer(method, parameters);
      }),
      showSession: (sessionId) => {
        const revision =
          log.length === 0 ? SESSION.revision : (script.later ?? "4");
        log.push(["session.show", sessionId]);
        return Effect.succeed({
          ok: true,
          value: { method: "session.show", session: { ...SESSION, revision } },
        });
      },
    }),
  )(argv, "0.0.0", {
    ...(script.prompt === undefined
      ? {}
      : { interactive: true, prompt: () => Effect.succeed(script.prompt) }),
    stderr: (text) => stderr.push(text),
    stdin: () => Effect.succeed(script.input ?? ""),
    stdout: (text) => stdout.push(text),
  });
  return { code, log, stderr: stderr.join(""), stdout: stdout.join("") };
};

const SEND = [
  "session",
  "command",
  "send",
  "session_1",
  "compact",
  "--expected-revision",
  "4",
  "--command-id",
  "command_1",
];

void test("session command list prints each declared command by class, a refused one with the operation to use and a Project's own with its description", async () => {
  const { code, log, stdout } = await run([
    "session",
    "command",
    "list",
    "--session",
    "session_1",
  ]);

  assert.equal(code, 0);
  assert.deepEqual(log, [["session.command.list", { sessionId: "session_1" }]]);
  assert.equal(
    stdout,
    "claude-code 2.1.302\n/status\tread-only\n/compact\tmutating\n/login\trefused\tlogin\tconnection.login.start\n/p9-marker\tcustom\tReply with the marker\n/plain\tcustom\t-\n",
  );
});

void test("session command send previews, then confirms with that preview, and sends nothing on --dry-run", async () => {
  const dry = await run(["--json", ...SEND, "--dry-run"]);
  const sent = await run([
    "--json",
    ...SEND,
    "--arguments",
    "keep the plan",
    "--yes",
  ]);

  assert.equal(dry.code, 0);
  assert.deepEqual(
    dry.log.map(([method]) => method),
    ["session.command.preview"],
  );
  assert.equal(sent.code, 0);
  const bound = {
    arguments: "keep the plan",
    command: "compact",
    commandId: "command_1",
    expectedRevision: "4",
    sessionId: "session_1",
  };
  assert.deepEqual(sent.log, [
    ["session.command.preview", bound],
    [
      "session.command.confirm",
      {
        ...bound,
        inputDigest: DIGEST,
        proof: PROOF,
        validUntil: VALID_UNTIL,
      },
    ],
  ]);
  assert.equal(
    field(field(JSON.parse(sent.stdout), "result"), "command"),
    "session.command.confirm",
  );
});

void test("a piped preview confirms alone, and a declined prompt sends nothing", async () => {
  const dry = await run(["--json", ...SEND, "--dry-run"]);
  const piped = await run(
    ["--json", "session", "command", "send", "--confirm-stdin"],
    {
      input: dry.stdout,
    },
  );
  const declined = await run(SEND, { prompt: "n" });

  assert.equal(piped.code, 0);
  assert.deepEqual(
    piped.log.map(([method]) => method),
    ["session.command.confirm"],
  );
  assert.equal(declined.code, 1);
  assert.deepEqual(
    declined.log.map(([method]) => method),
    ["session.command.preview"],
  );
  assert.match(declined.stderr, /Command:\s+\/compact/u);
});

void test("an undeclared or refused command fails naming it with the permission exit, and nothing is confirmed", async () => {
  const undeclared = await run([
    ...SEND.slice(0, 4),
    "deploy",
    ...SEND.slice(5),
    "--yes",
  ]);
  const refused = await run([
    ...SEND.slice(0, 4),
    "/login",
    ...SEND.slice(5),
    "--yes",
  ]);

  assert.deepEqual(
    [undeclared, refused].map(({ code, log }) => [
      code,
      log.map(([method, parameters]) => [method, field(parameters, "command")]),
    ]),
    [
      [77, [["session.command.preview", "deploy"]]],
      [77, [["session.command.preview", "login"]]],
    ],
  );
  assert.match(undeclared.stderr, /declares no \/deploy command/u);
  assert.match(
    refused.stderr,
    /\/login is refused: it changes login, which Maia owns\./u,
  );
});

const SEND_UNNAMED = ["session", "command", "send", "session_1", "compact"];

/** The Node's refusal of a preview with the conflict code: a Session that moved, or one that cannot take the command. */
const conflict = (message: string): ScriptedAnswer => ({
  error: { code: "storage_conflict", message, retryable: true },
  ok: false,
});

void test("session command send without --expected-revision reads the Session's revision before its preview", async () => {
  const { code, log, stderr } = await run([...SEND_UNNAMED, "--dry-run"]);
  assert.equal(code, 0, stderr);
  assert.deepEqual(
    log.map(([method]) => method),
    ["session.show", "session.command.preview"],
  );
  assert.equal(field(log[1]?.[1], "expectedRevision"), "4");
});

void test("session command send at a named revision reads nothing", async () => {
  const { code, log } = await run([...SEND, "--dry-run"]);
  assert.equal(code, 0);
  assert.deepEqual(
    log.map(([method]) => method),
    ["session.command.preview"],
  );
});

void test("session command send whose Session moves between the read and the preview says to run the command again, and names no command its options would change", async () => {
  const moved = await run([...SEND_UNNAMED, "--yes"], {
    later: "5",
    preview: conflict("The session revision changed."),
  });
  assert.equal(moved.code, 75);
  assert.equal(
    moved.stderr,
    "maia: The revision changed after this command read it (4, now 5). Run the command again.\n",
  );
  assert.deepEqual(
    moved.log.map(([method]) => method),
    ["session.show", "session.command.preview", "session.show"],
  );
});

void test("session command send keeps the Node's message for a conflict that left the revision unchanged", async () => {
  const idle = await run([...SEND_UNNAMED, "--yes"], {
    preview: conflict("The session is idle, not running."),
  });
  assert.equal(idle.code, 75);
  assert.equal(idle.stderr, "maia: The session is idle, not running.\n");
});

void test("session command send needs the revision of a retry's first attempt and two positionals", async () => {
  const noRevision = await run([
    "session",
    "command",
    "send",
    "session_1",
    "compact",
    "--command-id",
    "command_1",
    "--yes",
  ]);
  const noCommand = await run([
    "session",
    "command",
    "send",
    "session_1",
    "--expected-revision",
    "4",
    "--yes",
  ]);

  assert.deepEqual(
    [noRevision, noCommand].map(({ code, log }) => [code, log.length]),
    [
      [64, 0],
      [64, 0],
    ],
  );
  assert.match(noRevision.stderr, /--expected-revision/u);
});
