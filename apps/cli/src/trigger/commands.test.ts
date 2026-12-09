import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { type CliIo, makeCli } from "../index.js";
import {
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

const at = "2026-12-08T09:00:00.000Z";
const sessionId = `session_${"c".repeat(32)}`;
const watchedId = `session_${"d".repeat(32)}`;
const UNKNOWN = `trg_${"f".repeat(32)}`;

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;
const textField = (value: unknown, name: string): string => {
  const found = field(value, name);
  return typeof found === "string" ? found : "";
};

const failure = (code: string, message: string) =>
  ({ error: { code, message, retryable: false }, ok: false }) as const;

const receiptOf = (method: string, commandId: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId,
  createdAt: at,
  eventCursor: "3",
  method,
  receiptId: "receipt_trigger1",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: sessionId, type: "session-trigger" },
  updatedAt: at,
});

type Trigger = Readonly<Record<string, unknown>> & {
  readonly state: string;
  readonly triggerId: string;
};

/** A `time` trigger's schedule: its instant or its interval. */
const scheduleOf = (due: unknown, everyMinutes: unknown) => {
  if (typeof due === "string") return { at: due };
  return typeof everyMinutes === "number" ? { everyMinutes } : undefined;
};

/** The trigger a create arms: the parameters it names, armed, with the Node's defaults for the rest. */
const armed = (parameters: unknown, count: number): Trigger => {
  const {
    at: due,
    commandId: _commandId,
    everyMinutes,
    expiresInMinutes: _expires,
    repeat: _repeat,
    until,
    ...rest
  } = parameters as Readonly<Record<string, unknown>>;
  const schedule = scheduleOf(due, everyMinutes);
  return {
    createdAt: at,
    createdBy: "actor_local_user",
    delivery: "steer",
    expiresAt: "2026-12-09T09:00:00.000Z",
    firesUsed: 0,
    maxFires: 1,
    origin: "person",
    ...(schedule === undefined
      ? { topics: until === undefined ? [] : ["merged"] }
      : { schedule, topics: ["due"] }),
    ...rest,
    state: "armed",
    triggerId: `trg_${String(count).padStart(32, "0")}`,
    updatedAt: at,
  };
};

/**
 * A Node that keeps triggers as the protocol says: a create arms one, a list
 * and a show read them, a cancel ends the armed ones it names and refuses an
 * ID it does not hold, as the Node does.
 */
const triggerNode = () => {
  const triggers = new Map<string, Trigger>();
  const answer = (payload: unknown): ScriptedAnswer => {
    const parameters = field(payload, "parameters");
    const method = textField(payload, "method");
    const commandId = textField(parameters, "commandId");
    if (method === "trigger.create") {
      const trigger = armed(parameters, triggers.size + 1);
      triggers.set(trigger.triggerId, trigger);
      return {
        ok: true,
        result: {
          commandId,
          delivery: "new",
          method,
          receipt: receiptOf(method, commandId),
          trigger,
        },
      };
    }
    if (method === "trigger.list")
      return {
        ok: true,
        result: { items: [...triggers.values()].toReversed(), method },
      };
    const ids =
      method === "trigger.show"
        ? [textField(parameters, "triggerId")]
        : (field(parameters, "triggerIds") as readonly string[]);
    const missing = ids.find((id) => !triggers.has(id));
    if (missing !== undefined)
      return failure(
        "resource_not_found",
        `No trigger ${missing} exists on this Node.`,
      );
    if (method === "trigger.show")
      return {
        ok: true,
        result: { fires: [], method, trigger: triggers.get(ids[0] ?? "") },
      };
    const ended = ids.map((id) => {
      const before = triggers.get(id);
      const after = {
        ...before,
        state: before?.state === "armed" ? "cancelled" : (before?.state ?? ""),
        triggerId: id,
      };
      triggers.set(id, after);
      return after;
    });
    return {
      ok: true,
      result: {
        commandId,
        delivery: "new",
        method,
        receipt: receiptOf(method, commandId),
        triggers: ended,
      },
    };
  };
  return { answer, triggers };
};

const fixture = (answer: (payload: unknown) => ScriptedAnswer) => {
  const requests: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    stdin: () => Effect.succeed(""),
    stdout: (text) => {
      stdout.push(text);
    },
  };
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(scriptedTransport(answer, requests)),
      ),
      NO_REMOTE_NODES,
    ),
  );
  return {
    requests,
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
    stderr: () => stderr.join(""),
    stdout: () => stdout.join(""),
    take: () => {
      const text = stdout.join("");
      stdout.length = 0;
      return text;
    },
  };
};

const jsonOf = (text: string): unknown => JSON.parse(text);
const COMMAND = ["--command-id", "command_trigger1"] as const;
const FIRST = `trg_${"1".padStart(32, "0")}`;
const SECOND = `trg_${"2".padStart(32, "0")}`;

void test("trigger create sends a session trigger's target, topics, delivery, expiry and note as the create schema names them", async () => {
  const output = fixture(triggerNode().answer);
  assert.equal(
    await output.run([
      "trigger",
      "create",
      sessionId,
      "--source",
      "session",
      "--target",
      watchedId,
      "--topic",
      "turn.settled",
      "--topic",
      "question",
      "--repeat",
      "--max-fires",
      "3",
      "--delivery",
      "queue",
      "--expires",
      "2h",
      "--note",
      "Review once it lands, then merge.",
      ...COMMAND,
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    {
      method: "trigger.create",
      parameters: {
        commandId: "command_trigger1",
        delivery: "queue",
        expiresInMinutes: 120,
        maxFires: 3,
        note: "Review once it lands, then merge.",
        repeat: true,
        sessionId,
        source: "session",
        target: { sessionId: watchedId },
        topics: ["turn.settled", "question"],
      },
    },
  ]);
  assert.equal(output.stdout(), `${FIRST}\tarmed\treceipt_trigger1\tnew\n`);
});

void test("trigger create sends a time trigger's instant in UTC, or its interval in minutes", async () => {
  const output = fixture(triggerNode().answer);
  assert.equal(
    await output.run([
      "trigger",
      "create",
      sessionId,
      "--source",
      "time",
      "--at",
      "2026-12-08T10:30+01:00",
      ...COMMAND,
    ]),
    0,
  );
  assert.equal(
    await output.run([
      "trigger",
      "create",
      sessionId,
      "--source",
      "time",
      "--every",
      "1h",
      "--max-fires",
      "4",
      ...COMMAND,
    ]),
    0,
  );
  assert.deepEqual(
    output.requests.map((request) => field(request, "parameters")),
    [
      {
        at: "2026-12-08T09:30:00.000Z",
        commandId: "command_trigger1",
        sessionId,
        source: "time",
      },
      {
        commandId: "command_trigger1",
        everyMinutes: 60,
        maxFires: 4,
        sessionId,
        source: "time",
      },
    ],
  );
});

void test("trigger create sends a pull request trigger's link, topics and until merged, and --json prints the trigger", async () => {
  const output = fixture(triggerNode().answer);
  assert.equal(
    await output.run([
      "trigger",
      "create",
      sessionId,
      "--source",
      "pull_request",
      "--link",
      "prl_0001",
      "--topic",
      "checks.failed",
      "--topic",
      "review.changes_requested",
      ...COMMAND,
    ]),
    0,
  );
  assert.equal(
    await output.run([
      "--json",
      "trigger",
      "create",
      sessionId,
      "--source",
      "pull_request",
      "--link",
      "prl_0001",
      "--until",
      "merged",
      ...COMMAND,
    ]),
    0,
  );
  assert.deepEqual(
    output.requests.map((request) => field(request, "parameters")),
    [
      {
        commandId: "command_trigger1",
        sessionId,
        source: "pull_request",
        target: { linkId: "prl_0001" },
        topics: ["checks.failed", "review.changes_requested"],
      },
      {
        commandId: "command_trigger1",
        sessionId,
        source: "pull_request",
        target: { linkId: "prl_0001" },
        until: "merged",
      },
    ],
  );
  const created = jsonOf(output.take().split("\n").at(-2) ?? "");
  assert.equal(field(field(created, "result"), "command"), "trigger.create");
  assert.deepEqual(
    field(
      field(field(field(created, "result"), "result"), "trigger"),
      "target",
    ),
    { linkId: "prl_0001" },
  );
});

void test("trigger create makes a command ID when none is given", async () => {
  const output = fixture(triggerNode().answer);
  assert.equal(
    await output.run([
      "trigger",
      "create",
      sessionId,
      "--source",
      "time",
      "--every",
      "5m",
    ]),
    0,
  );
  assert.match(
    textField(field(output.requests[0], "parameters"), "commandId"),
    /^command_[0-9a-f]{32}$/u,
  );
});

void test("trigger create refuses a missing or mismatched source, target or schedule before any request", async () => {
  const refused = [
    ["--target", watchedId, "--topic", "question"],
    ["--source", "webhook"],
    ["--source", "session", "--topic", "question"],
    ["--source", "session", "--target", watchedId],
    [
      "--source",
      "session",
      "--target",
      watchedId,
      "--topic",
      "question",
      "--every",
      "5m",
    ],
    ["--source", "time", "--every", "5m", "--target", watchedId],
    ["--source", "time", "--every", "5m", "--repeat"],
    ["--source", "time", "--every", "90s"],
    ["--source", "time", "--every", "8d"],
    ["--source", "time", "--at", "2026-12-08T10:30"],
    ["--source", "time", "--at", "tomorrow"],
    ["--source", "time", "--every", "5m", "--max-fires", "101"],
    ["--source", "time", "--every", "5m", "--expires", "0m"],
    ["--source", "pull_request", "--topic", "merged"],
    ["--source", "pull_request", "--link", "prl_0001"],
    ["--source", "pull_request", "--link", "prl_0001", "--until", "closed"],
    [
      "--source",
      "pull_request",
      "--link",
      "prl_0001",
      "--until",
      "merged",
      "--target",
      watchedId,
    ],
    ["--source", "pull_request", "--link", "prl_0001", "--at", at],
    [
      "--source",
      "session",
      "--target",
      watchedId,
      "--link",
      "prl_0001",
      "--topic",
      "question",
    ],
    ["--source", "time", "--every", "5m", "--until", "merged"],
  ];
  const output = fixture(triggerNode().answer);
  const codes = await Promise.all(
    refused.map((options) =>
      output.run(["trigger", "create", sessionId, ...options, ...COMMAND]),
    ),
  );
  assert.deepEqual(
    codes,
    refused.map(() => 64),
  );
  assert.deepEqual(output.requests, []);
});

void test("create, list, show and cancel round-trip one trigger, and --json prints each SDK result under its method", async () => {
  const node = triggerNode();
  const output = fixture(node.answer);
  const create = [
    "--json",
    "trigger",
    "create",
    sessionId,
    "--source",
    "session",
    "--target",
    watchedId,
    "--topic",
    "turn.settled",
    ...COMMAND,
  ];
  assert.equal(await output.run(create), 0);
  const created = jsonOf(output.take());
  assert.deepEqual(field(created, "ok"), true);
  assert.equal(field(field(created, "result"), "command"), "trigger.create");
  const trigger = field(field(field(created, "result"), "result"), "trigger");
  assert.equal(field(trigger, "triggerId"), FIRST);
  assert.equal(field(trigger, "state"), "armed");

  assert.equal(
    await output.run(["--json", "trigger", "list", "--session", sessionId]),
    0,
  );
  assert.deepEqual(jsonOf(output.take()), {
    ok: true,
    result: {
      command: "trigger.list",
      result: { items: [trigger], method: "trigger.list" },
    },
  });

  assert.equal(await output.run(["--json", "trigger", "show", FIRST]), 0);
  assert.deepEqual(jsonOf(output.take()), {
    ok: true,
    result: {
      command: "trigger.show",
      result: { fires: [], method: "trigger.show", trigger },
    },
  });

  assert.equal(
    await output.run(["--json", "trigger", "cancel", FIRST, ...COMMAND]),
    0,
  );
  const cancelled = jsonOf(output.take());
  assert.equal(field(field(cancelled, "result"), "command"), "trigger.cancel");
  assert.deepEqual(
    field(field(field(cancelled, "result"), "result"), "triggers"),
    [{ ...(trigger as object), state: "cancelled" }],
  );
  assert.deepEqual(
    output.requests.map((request) => field(request, "method")),
    ["trigger.create", "trigger.list", "trigger.show", "trigger.cancel"],
  );
});

void test("trigger list and show print a table and a record as text", async () => {
  const output = fixture(triggerNode().answer);
  assert.equal(await output.run(["trigger", "list"]), 0);
  assert.equal(output.take(), "No triggers.\n");
  await output.run([
    "trigger",
    "create",
    sessionId,
    "--source",
    "session",
    "--target",
    watchedId,
    "--topic",
    "question",
    ...COMMAND,
  ]);
  await output.run([
    "trigger",
    "create",
    sessionId,
    "--source",
    "time",
    "--every",
    "30m",
    ...COMMAND,
  ]);
  output.take();
  assert.equal(
    await output.run(["trigger", "list", "--state", "armed", "--limit", "5"]),
    0,
  );
  const rows = output.take().split("\n");
  assert.match(
    rows[0] ?? "",
    /^TRIGGER\s+SESSION\s+SOURCE\s+STATE\s+FIRES\s+WATCHES\s+TOPICS$/u,
  );
  assert.match(
    rows[1] ?? "",
    new RegExp(
      `^${SECOND}\\s+${sessionId}\\s+time\\s+armed\\s+0/1\\s+every 30m\\s+due$`,
      "u",
    ),
  );
  assert.match(
    rows[2] ?? "",
    new RegExp(
      `^${FIRST}\\s+${sessionId}\\s+session\\s+armed\\s+0/1\\s+${watchedId}\\s+question$`,
      "u",
    ),
  );
  assert.deepEqual(field(output.requests.at(-1), "parameters"), {
    limit: 5,
    state: "armed",
  });
  assert.equal(await output.run(["trigger", "show", FIRST]), 0);
  const record = output.take();
  assert.match(record, new RegExp(`^Trigger: +${FIRST}\n`, "u"));
  assert.match(record, new RegExp(`\nWatches: +${watchedId}\n`, "u"));
  assert.match(record, /\nState: +armed\n/u);
});

void test("trigger list refuses both --session and --project before any request", async () => {
  const output = fixture(triggerNode().answer);
  assert.equal(
    await output.run([
      "trigger",
      "list",
      "--session",
      sessionId,
      "--project",
      `project_${"a".repeat(32)}`,
    ]),
    64,
  );
  assert.deepEqual(output.requests, []);
});

void test("trigger cancel refuses an ID the Node does not hold, and never takes all", async () => {
  const output = fixture(triggerNode().answer);
  assert.equal(
    await output.run(["--json", "trigger", "cancel", UNKNOWN, ...COMMAND]),
    66,
  );
  assert.deepEqual(jsonOf(output.stderr()), {
    error: {
      code: "resource_not_found",
      message: `No trigger ${UNKNOWN} exists on this Node.`,
      retryable: false,
    },
    ok: false,
  });
  const sent = output.requests.length;
  assert.notEqual(
    await output.run(["trigger", "cancel", "all", ...COMMAND]),
    0,
  );
  assert.notEqual(await output.run(["trigger", "cancel", ...COMMAND]), 0);
  assert.equal(output.requests.length, sent);
});
