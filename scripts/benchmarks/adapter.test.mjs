import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createMaiaAdapter, UNSUPPORTED, VERBS } from "./adapter.mjs";

/**
 * The Maia adapter contract: all 14 verbs answer `ok`, `failed` or
 * `unsupported` and never throw; each supported verb runs the right command
 * and reads its JSON; each unsupported verb is `unsupported` without running
 * the CLI. The fake CLI is the one the story verifiers use, wrapped to log
 * each call: its arguments joined by `|`, then its standard input after `< `.
 *
 * @typedef {import("./adapter.mjs").Adapter} Adapter
 * @typedef {import("./adapter.mjs").Input} Input
 * @typedef {import("./adapter.mjs").Ok} Ok
 * @typedef {import("./adapter.mjs").Result} Result
 * @typedef {import("./adapter.mjs").Verb} Verb
 * @typedef {{ body?: object; raw?: string; status?: number }} Reply
 * @typedef {ReadonlyArray<readonly [string, Reply]>} World the fake CLI's replies by arguments joined with spaces
 */

const fake = join(
  dirname(fileURLToPath(import.meta.url)),
  "../fixtures/bench-stories/fakes/fake-maia.sh",
);
const scratch = mkdtempSync(join(tmpdir(), "maia-adapter-"));
const log = join(scratch, "calls.log");
const cli = join(scratch, "maia");
writeFileSync(
  cli,
  `#!/bin/sh\ninput=$(cat)\n(IFS='|'; echo "$*") >> "${log}"\n[ -n "$input" ] && echo "< $input" >> "${log}"\nexec /bin/sh "${fake}" "$@"\n`,
  { mode: 0o755 },
);

/** @param {string} name @param {string | undefined} value */
const setEnvironment = (name, value) => {
  if (value === undefined) Reflect.deleteProperty(process.env, name);
  else process.env[name] = value;
};
test.after(() => {
  rmSync(scratch, { force: true, recursive: true });
  setEnvironment("FAKE_MAIA_REPLIES", undefined);
  setEnvironment("MAIA_BENCH_CLI", undefined);
});

/** Starts the fake CLI with `world` and returns an adapter on it and the calls it sees. @param {World} world @param {string} [binary] */
const connect = (world, binary = cli) => {
  const replies = mkdtempSync(join(scratch, "replies-"));
  world.forEach(([key, { body, raw, status = 0 }]) => {
    const file = join(replies, key.replaceAll(" ", "_"));
    writeFileSync(`${file}.json`, raw ?? JSON.stringify(body));
    if (status !== 0) writeFileSync(`${file}.status`, String(status));
  });
  setEnvironment("FAKE_MAIA_REPLIES", replies);
  writeFileSync(log, "");
  return {
    adapter: createMaiaAdapter({ binary }),
    calls: () => readFileSync(log, "utf8").split("\n").filter(Boolean),
  };
};

/** @param {string} command @param {object} result @returns {Reply} */
const ok = (command, result) => ({
  body: { ok: true, result: { command, result } },
});
/** @param {string} command @param {object} result @returns {Reply} */
const flat = (command, result) => ({
  body: { ok: true, result: { command, ...result } },
});
/** @param {number} status @param {string} [message] @returns {Reply} */
const refusal = (status, message = "refused") => ({
  body: { error: { code: "usage", message }, ok: false },
  status,
});
/** A logged call: the arguments after `--json`. @param {...string} arguments_ */
const line = (...arguments_) => ["--json", ...arguments_].join("|");

const SEND = ["session", "turn", "send", "--session", "session_1"];
const SESSION = ["session", "show", "session_1"];
const QUEUE = ["session", "turn", "queue", "session_1"];
const PREVIEW = { nextFires: [], routineId: "routine_1" };

/** A Node where every supported verb has its answer. @type {World} */
const HEALTHY = [
  ["version", flat("version", { name: "maia", version: "0.1.0" })],
  [
    "connection list",
    ok("connection.list", {
      items: [{ connectionId: "conn_1", state: "enabled" }],
    }),
  ],
  [
    "session create --project project_1 --harness executor-a --effort high --text kumquat",
    ok("session.create", {
      revision: "1",
      sessionId: "session_1",
      state: "running",
    }),
  ],
  [
    SESSION.join(" "),
    ok("session.show", { id: "session_1", revision: "3", state: "ready" }),
  ],
  [
    `${SEND.join(" ")} --prompt-stdin --expected-revision 3`,
    ok("turn.send", { sessionId: "session_1", turnId: "turn_1" }),
  ],
  [
    "session turn show --session session_1 --latest --include-content",
    ok("turn.show", {
      turn: { id: "turn_1", responseText: "kumquat", state: "completed" },
    }),
  ],
  [
    "session wait session_1 --activity idle,waiting_approval,stopped --timeout 5m",
    ok("session.wait", { satisfied: true }),
  ],
  [
    QUEUE.join(" "),
    ok("turn.queue.list", {
      activeTurn: { id: "turn_1", state: "running" },
      queue: [],
    }),
  ],
  [
    "session turn interrupt turn_1 --expected-session-revision 3",
    ok("turn.interrupt", { sessionId: "session_1", turnId: "turn_1" }),
  ],
  [
    "session resume session_1 --expected-revision 3 --timeout 100s",
    ok("session.resume", {
      revision: "4",
      sessionId: "session_1",
      state: "running",
    }),
  ],
  [
    "session list --all --limit 100",
    ok("session.list", {
      items: [{ id: "session_1", node: "local", state: "running" }],
    }),
  ],
  ["routine create --input-stdin --dry-run", ok("routine.create", PREVIEW)],
  [
    "routine create --confirm-stdin",
    ok("routine.create", { routineId: "routine_1" }),
  ],
];

/** The inputs of the supported verbs, what each runs and the data it reads. @type {ReadonlyArray<{ calls: ReadonlyArray<string>; data: object; input: Input; verb: Verb }>} */
const CASES = [
  {
    calls: [line("version")],
    data: { version: "0.1.0" },
    input: {},
    verb: "version",
  },
  {
    calls: [line("connection", "list")],
    data: { loggedIn: true },
    input: {},
    verb: "loginCheck",
  },
  {
    calls: [
      line(
        "session",
        "create",
        "--project",
        "project_1",
        "--harness",
        "executor-a",
        "--effort",
        "high",
        "--text",
        "kumquat",
      ),
    ],
    data: { session: "session_1" },
    input: {
      effort: "high",
      harness: "executor-a",
      project: "project_1",
      text: "kumquat",
    },
    verb: "start",
  },
  {
    calls: [
      line(...SESSION),
      line(...SEND, "--prompt-stdin", "--expected-revision", "3"),
      "< Remember the codeword marigold",
    ],
    data: { turn: "turn_1" },
    input: { session: "session_1", text: "Remember the codeword marigold" },
    verb: "send",
  },
  {
    calls: [
      line(
        "session",
        "turn",
        "show",
        "--session",
        "session_1",
        "--latest",
        "--include-content",
      ),
    ],
    data: { state: "completed", text: "kumquat" },
    input: { session: "session_1" },
    verb: "read",
  },
  {
    calls: [
      line(
        "session",
        "wait",
        "session_1",
        "--activity",
        "idle,waiting_approval,stopped",
        "--timeout",
        "5m",
      ),
    ],
    data: { settled: true },
    input: { session: "session_1", timeout: "5m" },
    verb: "wait",
  },
  {
    calls: [
      line(...SESSION),
      line(...QUEUE),
      line(
        "session",
        "turn",
        "interrupt",
        "turn_1",
        "--expected-session-revision",
        "3",
      ),
    ],
    data: { turn: "turn_1" },
    input: { session: "session_1" },
    verb: "interrupt",
  },
  {
    calls: [
      line(...SESSION),
      line(
        "session",
        "resume",
        "session_1",
        "--expected-revision",
        "3",
        "--timeout",
        "100s",
      ),
    ],
    data: { session: "session_1", state: "running" },
    input: { session: "session_1" },
    verb: "resume",
  },
  {
    calls: [line("session", "list", "--all", "--limit", "100")],
    data: { sessions: [{ id: "session_1", state: "running" }] },
    input: {},
    verb: "list",
  },
  {
    calls: [
      line("routine", "create", "--input-stdin", "--dry-run"),
      '< {"name":"nightly"}',
      line("routine", "create", "--confirm-stdin"),
      `< ${JSON.stringify(PREVIEW)}`,
    ],
    data: { routine: "routine_1" },
    input: { routine: { name: "nightly" } },
    verb: "schedule",
  },
  {
    calls: [],
    data: {
      supported: VERBS.filter((verb) => !(verb in UNSUPPORTED)),
      unsupported: UNSUPPORTED,
    },
    input: {},
    verb: "capabilities",
  },
];

const INPUTS = new Map(CASES.map(({ input, verb }) => [verb, input]));
/** The supported verbs that run the CLI. */
const running = [...INPUTS.keys()].filter((verb) => verb !== "capabilities");
/** The verbs the CLI cannot do. */
const missing = Object.keys(UNSUPPORTED);

/** A verb's answer, with its own test input unless the call passes one. @param {Adapter} adapter @param {string} verb @param {Input} [input] @returns {Result} */
const answer = (
  adapter,
  verb,
  input = INPUTS.get(/** @type {Verb} */ (verb)),
) => adapter[/** @type {Verb} */ (verb)](input);

/** @param {Result} result */
const reasonOf = (result) => (result.status === "ok" ? "" : result.reason);

/** Every command of the healthy Node answers with `reply`. @param {Reply} reply @returns {World} */
const answering = (reply) => HEALTHY.map(([key]) => [key, reply]);

/** @param {string} verb @param {World} world */
const stopped = (verb, world) => {
  const { adapter, calls } = connect(world);
  return { result: answer(adapter, verb), seen: calls() };
};

void test("the adapter has exactly the 14 verbs", () => {
  assert.equal(VERBS.length, 14);
  assert.deepEqual(
    Object.keys(createMaiaAdapter({ binary: cli })).sort(),
    [...VERBS].sort(),
  );
  assert.deepEqual([...INPUTS.keys(), ...missing].sort(), [...VERBS].sort());
});

CASES.forEach(({ calls, data, input, verb }) => {
  void test(`${verb} runs its commands and reads the JSON`, () => {
    const { adapter, calls: seen } = connect(HEALTHY);
    assert.deepEqual(answer(adapter, verb, input), { data, status: "ok" });
    assert.deepEqual(seen(), calls);
  });
});

Object.entries(UNSUPPORTED).forEach(([verb, reason]) => {
  void test(`${verb} is unsupported and never runs the CLI`, () => {
    const { adapter, calls } = connect(HEALTHY);
    assert.deepEqual(answer(adapter, verb, {}), {
      reason,
      status: "unsupported",
    });
    assert.match(reason, /^no maia command /u);
    assert.deepEqual(calls(), []);
    const absent = createMaiaAdapter({ binary: join(scratch, "absent") });
    assert.equal(answer(absent, verb, {}).status, "unsupported");
  });
});

void test("every verb is answered, and the capabilities agree with the answers", () => {
  const { adapter } = connect(HEALTHY);
  const results = VERBS.map((verb) => answer(adapter, verb));
  assert.equal(results.filter(({ status }) => status !== "failed").length, 14);
  assert.equal(results.filter(({ status }) => status === "ok").length, 11);
  const { data } = /** @type {Ok} */ (answer(adapter, "capabilities"));
  const { unsupported } = /** @type {{ unsupported: object }} */ (data);
  VERBS.forEach((verb, index) => {
    assert.equal(
      results[index]?.status === "unsupported",
      verb in unsupported,
      verb,
    );
  });
});

void test("a login check without an enabled account says so", () => {
  const { adapter } = connect([
    ["connection list", ok("connection.list", { items: [] })],
  ]);
  assert.deepEqual(answer(adapter, "loginCheck"), {
    data: { loggedIn: false },
    status: "ok",
  });
});

/** What a CLI that fails looks like: the name of the failure and its replies. @type {ReadonlyArray<readonly [string, World]>} */
const FAILURES = [
  ["a command it does not know", []],
  ["a refusal", answering(refusal(66, "no such Session"))],
  ["an answer that is not JSON", answering({ raw: "<html>" })],
  [
    "an ok that is false",
    answering({ body: { error: { message: "no" }, ok: false } }),
  ],
];

void test("a CLI that refuses or answers badly fails every verb that runs it and throws for none", () => {
  FAILURES.forEach(([name, world]) => {
    const { adapter } = connect(world);
    running.forEach((verb) => {
      const result = answer(adapter, verb);
      assert.equal(result.status, "failed", `${verb} with ${name}`);
      assert.match(
        reasonOf(result),
        /^maia .* (exited \d+|gave no answer|refused: no$)/u,
        `${verb} with ${name}`,
      );
    });
  });
  const refused = connect([
    [SESSION.join(" "), refusal(66, "no such Session")],
  ]);
  assert.match(
    reasonOf(answer(refused.adapter, "send")),
    /exited 66: no such Session/u,
  );
  const late = connect([
    [
      "session wait session_1 --activity idle,waiting_approval,stopped --timeout 5m",
      refusal(74, "the deadline passed"),
    ],
  ]);
  assert.match(reasonOf(answer(late.adapter, "wait")), /exited 74/u);
});

void test("a missing CLI fails every verb that needs it", () => {
  const { adapter } = connect(HEALTHY, join(scratch, "absent"));
  running.forEach((verb) => {
    const result = answer(adapter, verb);
    assert.equal(result.status, "failed", verb);
    assert.match(reasonOf(result), /gave no answer/u);
  });
});

void test("a verb with an input missing fails and runs nothing", () => {
  const { adapter, calls } = connect(HEALTHY);
  const needing = running.filter(
    (verb) => !["list", "loginCheck", "version"].includes(verb),
  );
  assert.equal(needing.length, 7);
  needing.forEach((verb) => {
    const result = answer(adapter, verb, {});
    assert.equal(result.status, "failed", verb);
    assert.match(reasonOf(result), /is missing/u);
  });
  assert.deepEqual(calls(), []);
});

void test("a step that fails stops the verb before its change", () => {
  const withoutShow = HEALTHY.filter(([key]) => key !== SESSION.join(" "));
  ["send", "interrupt", "resume"].forEach((verb) => {
    const { result, seen } = stopped(verb, withoutShow);
    assert.equal(result.status, "failed", verb);
    assert.deepEqual(seen, [line(...SESSION)], verb);
  });
  const idle = stopped("interrupt", [
    ...HEALTHY.filter(([key]) => key !== QUEUE.join(" ")),
    [QUEUE.join(" "), ok("turn.queue.list", { queue: [] })],
  ]);
  assert.match(reasonOf(idle.result), /no running turn/u);
  assert.deepEqual(idle.seen, [line(...SESSION), line(...QUEUE)]);
  const unpreviewed = stopped(
    "schedule",
    HEALTHY.filter(([key]) => !key.endsWith("--dry-run")),
  );
  assert.equal(unpreviewed.result.status, "failed");
  assert.deepEqual(unpreviewed.seen, [
    line("routine", "create", "--input-stdin", "--dry-run"),
    '< {"name":"nightly"}',
  ]);
});

void test("the CLI under test defaults to MAIA_BENCH_CLI", () => {
  connect(HEALTHY);
  setEnvironment("MAIA_BENCH_CLI", cli);
  assert.deepEqual(createMaiaAdapter().version(), {
    data: { version: "0.1.0" },
    status: "ok",
  });
});
