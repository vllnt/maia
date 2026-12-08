import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { type CliIo, makeCli } from "../index.js";
import {
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

const digest = "d".repeat(64);
const proof = "p".repeat(43);
const validUntil = "2026-11-19T10:00:30.000Z";
const preview = {
  commandId: "command_rollback",
  from: "1.4.0",
  inputDigest: digest,
  method: "node.update.rollback.preview",
  node: "node-a",
  proof,
  revision: "7",
  validUntil,
} as const;
const confirmation = {
  commandId: "command_rollback",
  from: "1.4.0",
  inputDigest: digest,
  node: "node-a",
  proof,
  revision: "7",
  validUntil,
} as const;
const confirmed = {
  from: "1.4.0",
  method: "node.update.rollback.confirm",
  node: "node-a",
  receiptId: "receipt_rollback",
  replayed: false,
  revision: "8",
} as const;
const NO_PERSON = /No person can confirm here/u;

const fixture = (
  answer: (method: string) => ScriptedAnswer,
  options: { readonly input?: unknown; readonly prompt?: string } = {},
) => {
  const requests: { readonly method: string; readonly parameters: unknown }[] =
    [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    ...(options.prompt === undefined
      ? {}
      : {
          interactive: true,
          prompt: () => Effect.succeed(options.prompt),
        }),
    stderr: (text) => {
      stderr.push(text);
    },
    stdin: () => Effect.succeed(JSON.stringify(options.input ?? {})),
    stdout: (text) => {
      stdout.push(text);
    },
  };
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(
          scriptedTransport(
            (payload) =>
              answer(String(Reflect.get(new Object(payload), "method"))),
            requests,
          ),
        ),
      ),
    ),
  );
  return {
    methods: () => requests.map(({ method }) => method),
    requests,
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
    stderr,
    stdout,
  };
};

const answering = (result: unknown, options?: Parameters<typeof fixture>[1]) =>
  fixture(() => ({ ok: true, result }), options);

/** A Node that answers a rollback's preview, then its confirmation. */
const rollbackNode = (options?: Parameters<typeof fixture>[1]) =>
  fixture(
    (method) => ({
      ok: true,
      result: method === "node.update.rollback.preview" ? preview : confirmed,
    }),
    options,
  );

const ROLLBACK = ["node", "update", "rollback", "node-a"] as const;
const WITH_ID = ["--command-id", "command_rollback"] as const;

void test("node update show prints the pause, each Node's state and an open repair in full", async () => {
  const output = answering({
    method: "node.update.show",
    nodes: [
      { name: "node-a", reachedAt: validUntil, version: "1.4.0" },
      {
        failed: "1.5.0",
        name: "node-b",
        repair: "database backup is missing",
        rollbackRequested: true,
        version: "1.4.0",
        watching: "1.4.0",
      },
    ],
    paused: true,
    reason: "release freeze",
    revision: "5",
  });
  assert.equal(await output.run(["node", "update", "show"]), 0);
  assert.deepEqual(output.requests, [
    { method: "node.update.show", parameters: {} },
  ]);
  const text = output.stdout.join("");
  assert.match(text, /Updates: +paused/u);
  assert.match(text, /Reason: +release freeze/u);
  assert.match(text, /node-a +1\.4\.0 +-/u);
  assert.match(
    text,
    /node-b +1\.4\.0 +watching 1\.4\.0, rolled back 1\.5\.0, rollback requested, repair open/u,
  );
  assert.match(text, /Repair node-b: database backup is missing/u);
});

void test("node update show says which release the updater holds and why", async () => {
  const reason =
    "1.5.0 would migrate the data of profile default, and the macOS updater does not install a release that migrates data yet.";
  const output = answering({
    method: "node.update.show",
    nodes: [
      { failed: "1.5.0", heldReason: reason, name: "local", version: "1.4.0" },
    ],
    paused: false,
    revision: "2",
  });
  assert.equal(await output.run(["node", "update", "show"]), 0);
  const text = output.stdout.join("");
  assert.match(text, /local +1\.4\.0 +held 1\.5\.0\n/u);
  assert.doesNotMatch(text, /rolled back/u);
  assert.ok(text.includes(`Held local: ${reason}\n`));
});

void test("node update show reports a Node the updater has no record of", async () => {
  const output = answering({
    method: "node.update.show",
    nodes: [],
    paused: false,
    revision: "0",
  });
  assert.equal(await output.run(["node", "update", "show"]), 0);
  assert.match(output.stdout.join(""), /Updates: +running/u);
  assert.match(output.stdout.join(""), /no record of a Node/u);
  const json = answering({
    method: "node.update.show",
    nodes: [],
    paused: false,
    revision: "0",
  });
  assert.equal(await json.run(["--json", "node", "update", "show"]), 0);
  assert.deepEqual(JSON.parse(json.stdout.join("")), {
    ok: true,
    result: {
      command: "node.update.show",
      result: {
        method: "node.update.show",
        nodes: [],
        paused: false,
        revision: "0",
      },
    },
  });
});

void test("node update pause sends its reason and command ID and prints the receipt", async () => {
  const output = answering({
    method: "node.update.pause",
    paused: true,
    reason: "release freeze",
    receiptId: "receipt_pause",
    replayed: false,
    revision: "6",
  });
  assert.equal(
    await output.run([
      "node",
      "update",
      "pause",
      "--reason",
      "release freeze",
      "--command-id",
      "command_pause",
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    {
      method: "node.update.pause",
      parameters: { commandId: "command_pause", reason: "release freeze" },
    },
  ]);
  assert.match(output.stdout.join(""), /Updates: +paused/u);
  assert.match(output.stdout.join(""), /Receipt: +receipt_pause/u);
});

void test("node update pause and resume mint a command ID when none is given, and resume prints the receipt", async () => {
  const pause = answering({
    method: "node.update.pause",
    paused: true,
    receiptId: "receipt_pause",
    replayed: false,
    revision: "6",
  });
  assert.equal(await pause.run(["node", "update", "pause"]), 0);
  const resume = answering({
    method: "node.update.resume",
    paused: false,
    receiptId: "receipt_resume",
    replayed: false,
    revision: "7",
  });
  assert.equal(await resume.run(["node", "update", "resume"]), 0);
  [pause, resume].forEach((output) => {
    const [request] = output.requests;
    assert.match(
      String(Reflect.get(new Object(request?.parameters), "commandId")),
      /^[A-Za-z0-9_.:-]+$/u,
    );
  });
  assert.deepEqual(Object.keys(pause.requests[0]?.parameters ?? {}), [
    "commandId",
  ]);
  assert.match(resume.stdout.join(""), /Updates: +running/u);
  assert.match(resume.stdout.join(""), /Receipt: +receipt_resume/u);
});

const nil: null = JSON.parse("null");

const checked = {
  available: "1.0.0-canary.9",
  channel: "canary",
  checkedAt: validUntil,
  current: "1.0.0-canary.8",
  method: "node.update.check",
  node: "node-a",
  paused: { reason: "release freeze" },
  policy: { revision: "3", value: "notify" },
  requested: nil,
  revision: "5",
  web: nil,
} as const;

void test("node update check prints what is running, what was found, the policy and the pause", async () => {
  const output = answering(checked);
  assert.equal(await output.run(["node", "update", "check"]), 0);
  assert.deepEqual(output.requests, [
    { method: "node.update.check", parameters: {} },
  ]);
  const text = output.stdout.join("");
  assert.match(text, /Running: +1\.0\.0-canary\.8/u);
  assert.match(text, /Channel: +canary/u);
  assert.match(text, /Available: +1\.0\.0-canary\.9/u);
  assert.match(text, /Checked: +2026-11-19T10:00:30\.000Z/u);
  assert.match(text, /Policy: +notify/u);
  assert.match(text, /Updates: +paused/u);
  assert.match(text, /Reason: +release freeze/u);
  assert.match(text, /Node: +node-a/u);
  const json = answering(checked);
  assert.equal(await json.run(["--json", "node", "update", "check"]), 0);
  assert.deepEqual(JSON.parse(json.stdout.join("")), {
    ok: true,
    result: { command: "node.update.check", result: checked },
  });
});

void test("node update check says so when no update run has found a release, and shows a running updater", async () => {
  const output = answering({
    ...checked,
    available: nil,
    checkedAt: nil,
    node: nil,
    paused: nil,
    policy: { revision: "0", unreadable: true, value: "manual" },
  });
  assert.equal(await output.run(["node", "update", "check"]), 0);
  const text = output.stdout.join("");
  assert.match(text, /Available: +none recorded yet/u);
  assert.match(text, /Policy: +manual \(the policy file is unreadable/u);
  assert.match(text, /Updates: +running/u);
  assert.doesNotMatch(text, /Checked:|Reason:|Node:|Requested:/u);
});

void test("node update check shows the release a person asked this Node to install", async () => {
  const requested = { at: validUntil, version: "1.0.0-canary.9" };
  const output = answering({ ...checked, requested });
  assert.equal(await output.run(["node", "update", "check"]), 0);
  assert.match(
    output.stdout.join(""),
    /Requested: +1\.0\.0-canary\.9 since 2026-11-19T10:00:30\.000Z/u,
  );
  const json = answering({ ...checked, requested });
  assert.equal(await json.run(["--json", "node", "update", "check"]), 0);
  assert.deepEqual(JSON.parse(json.stdout.join("")), {
    ok: true,
    result: {
      command: "node.update.check",
      result: { ...checked, requested },
    },
  });
});

void test("node update check prints the web app on one line, and nothing when the updater holds none", async () => {
  const web = {
    failure: {
      at: validUntil,
      attempts: 3,
      text: "The swap program ended with status 1.",
      version: "1.0.0-canary.9",
    },
    live: { at: validUntil, version: "1.0.0-canary.8" },
  };
  const output = answering({ ...checked, web });
  assert.equal(await output.run(["node", "update", "check"]), 0);
  assert.match(
    output.stdout.join(""),
    /Web: +1\.0\.0-canary\.8 live since 2026-11-19T10:00:30\.000Z; 1\.0\.0-canary\.9 failed 3 in a row: The swap program ended with status 1\./u,
  );
  const live = answering({ ...checked, web: { failure: nil, live: web.live } });
  assert.equal(await live.run(["node", "update", "check"]), 0);
  assert.match(live.stdout.join(""), /Web: +1\.0\.0-canary\.8 live since /u);
  assert.doesNotMatch(live.stdout.join(""), /failed/u);
  const empty = answering({ ...checked, web: { failure: nil, live: nil } });
  assert.equal(await empty.run(["node", "update", "check"]), 0);
  assert.doesNotMatch(empty.stdout.join(""), /Web:/u);
  const none = answering(checked);
  assert.equal(await none.run(["node", "update", "check"]), 0);
  assert.doesNotMatch(none.stdout.join(""), /Web:/u);
  const json = answering({ ...checked, web });
  assert.equal(await json.run(["--json", "node", "update", "check"]), 0);
  assert.deepEqual(JSON.parse(json.stdout.join("")), {
    ok: true,
    result: { command: "node.update.check", result: { ...checked, web } },
  });
});

const idleStatus = {
  blocking: [],
  blockingTotal: 0,
  idle: true,
  last: nil,
  method: "node.update.status",
  settings: nil,
  waiting: nil,
} as const;

const busyStatus = {
  ...idleStatus,
  blocking: [
    { sessionId: "session_a", why: "starting" },
    { sessionId: "session_b", why: "turn" },
  ],
  blockingTotal: 2,
  idle: false,
  waiting: { since: validUntil, version: "1.0.0-canary.9" },
} as const;

void test("node update status prints one line for an idle Node and no waiting line", async () => {
  const output = answering(idleStatus);
  assert.equal(await output.run(["node", "update", "status"]), 0);
  assert.deepEqual(output.requests, [
    { method: "node.update.status", parameters: {} },
  ]);
  assert.equal(output.stdout.join(""), "Idle: yes\n");
  const json = answering(idleStatus);
  assert.equal(await json.run(["--json", "node", "update", "status"]), 0);
  assert.deepEqual(JSON.parse(json.stdout.join("")), {
    ok: true,
    result: { command: "node.update.status", result: idleStatus },
  });
});

void test("node update status prints the count and each blocking Session with its reason, and the release it waits for", async () => {
  const output = answering(busyStatus);
  assert.equal(await output.run(["node", "update", "status"]), 0);
  assert.equal(
    output.stdout.join(""),
    [
      "Idle:    no, 2 Sessions block an update: session_a (starting), session_b (turn)",
      "Waiting: 1.0.0-canary.9 since 2026-11-19T10:00:30.000Z",
      "",
    ].join("\n"),
  );
  const one = answering({
    ...busyStatus,
    blocking: [{ sessionId: "session_a", why: "waiting-approval" }],
    blockingTotal: 1,
    waiting: nil,
  });
  assert.equal(await one.run(["node", "update", "status"]), 0);
  assert.equal(
    one.stdout.join(""),
    "Idle: no, 1 Session blocks an update: session_a (waiting-approval)\n",
  );
  const json = answering(busyStatus);
  assert.equal(await json.run(["--json", "node", "update", "status"]), 0);
  assert.deepEqual(JSON.parse(json.stdout.join("")), {
    ok: true,
    result: { command: "node.update.status", result: busyStatus },
  });
});

void test("node update status says how many Sessions block when the list is cut", async () => {
  const output = answering({ ...busyStatus, blockingTotal: 40 });
  assert.equal(await output.run(["node", "update", "status"]), 0);
  assert.match(
    output.stdout.join(""),
    /^Idle: +no, 40 Sessions block an update, the first 2: session_a \(starting\), session_b \(turn\)\n/u,
  );
});

void test("node update policy show prints the word and the revision a change must repeat", async () => {
  const output = answering({
    method: "node.update.policy.get",
    revision: "3",
    value: "notify",
  });
  assert.equal(await output.run(["node", "update", "policy", "show"]), 0);
  assert.deepEqual(output.requests, [
    { method: "node.update.policy.get", parameters: {} },
  ]);
  assert.match(output.stdout.join(""), /Policy: +notify/u);
  assert.match(output.stdout.join(""), /Revision: +3/u);
  const unreadable = answering({
    method: "node.update.policy.get",
    revision: "0",
    unreadable: true,
    value: "manual",
  });
  assert.equal(
    await unreadable.run(["--json", "node", "update", "policy", "show"]),
    0,
  );
  assert.deepEqual(JSON.parse(unreadable.stdout.join("")), {
    ok: true,
    result: {
      command: "node.update.policy.get",
      result: {
        method: "node.update.policy.get",
        revision: "0",
        unreadable: true,
        value: "manual",
      },
    },
  });
});

void test("node update policy set sends the word, the revision it read and its command ID, and prints the receipt", async () => {
  const output = answering({
    method: "node.update.policy.set",
    receiptId: "receipt_policy",
    replayed: false,
    revision: "4",
    value: "manual",
  });
  assert.equal(
    await output.run([
      "node",
      "update",
      "policy",
      "set",
      "manual",
      "--expected-revision",
      "3",
      "--command-id",
      "command_policy",
    ]),
    0,
  );
  assert.deepEqual(output.requests, [
    {
      method: "node.update.policy.set",
      parameters: {
        commandId: "command_policy",
        revision: "3",
        value: "manual",
      },
    },
  ]);
  assert.match(output.stdout.join(""), /Policy: +manual/u);
  assert.match(output.stdout.join(""), /Receipt: +receipt_policy/u);
  assert.match(output.stdout.join(""), /Revision: +4/u);
});

void test("node update policy set mints a command ID when none is given", async () => {
  const output = answering({
    method: "node.update.policy.set",
    receiptId: "receipt_policy",
    replayed: false,
    revision: "1",
    value: "automatic",
  });
  assert.equal(
    await output.run([
      "node",
      "update",
      "policy",
      "set",
      "automatic",
      "--expected-revision",
      "0",
    ]),
    0,
  );
  assert.match(
    String(
      Reflect.get(new Object(output.requests[0]?.parameters), "commandId"),
    ),
    /^[A-Za-z0-9_.:-]+$/u,
  );
});

const POLICY_SET = ["node", "update", "policy", "set", "manual"] as const;
const POLICY_CHANGED = {
  method: "node.update.policy.set",
  receiptId: "receipt_policy",
  replayed: false,
  revision: "4",
  value: "manual",
} as const;

/** The Node's refusal of a policy change with the conflict code. */
const policyConflict = (message: string): ScriptedAnswer => ({
  error: { code: "storage_conflict", message, retryable: true },
  ok: false,
});

/** A Node whose policy reads at revision 3, then at `later`, and that answers a change with `set`. */
const POLICY_SET_DONE: ScriptedAnswer = { ok: true, result: POLICY_CHANGED };
const policyNode = (set: ScriptedAnswer = POLICY_SET_DONE, later = "3") => {
  let reads = 0;
  return fixture((method) => {
    if (method !== "node.update.policy.get") return set;
    reads += 1;
    return {
      ok: true,
      result: { method, revision: reads === 1 ? "3" : later, value: "notify" },
    };
  });
};

void test("node update policy set without --expected-revision reads the policy's revision, then changes at it", async () => {
  const output = policyNode();
  assert.equal(await output.run(POLICY_SET), 0, output.stderr.join(""));
  assert.deepEqual(output.methods(), [
    "node.update.policy.get",
    "node.update.policy.set",
  ]);
  assert.equal(
    Reflect.get(new Object(output.requests[1]?.parameters), "revision"),
    "3",
  );
});

void test("node update policy set at a named revision reads nothing and keeps the Node's message", async () => {
  const output = policyNode(policyConflict("The update policy changed."), "4");
  assert.equal(
    await output.run([...POLICY_SET, "--expected-revision", "3"]),
    75,
  );
  assert.deepEqual(output.methods(), ["node.update.policy.set"]);
  assert.equal(output.stderr.join(""), "maia: The update policy changed.\n");
});

void test("node update policy set whose policy moves between the read and the change names the command to run again", async () => {
  const moved = policyNode(policyConflict("The update policy changed."), "4");
  assert.equal(await moved.run(POLICY_SET), 75);
  assert.equal(
    moved.stderr.join(""),
    "maia: The revision changed after this command read it (3, now 4). Run 'maia node update policy set manual' again.\n",
  );
  assert.deepEqual(moved.methods(), [
    "node.update.policy.get",
    "node.update.policy.set",
    "node.update.policy.get",
  ]);
  const still = policyNode(policyConflict("The updater is busy."));
  assert.equal(await still.run(POLICY_SET), 75);
  assert.equal(still.stderr.join(""), "maia: The updater is busy.\n");
});

void test("node update policy set refuses a command ID without its revision, an unknown word and a stray argument before any request", async () => {
  const output = answering({});
  const codes = await Promise.all(
    [
      [...POLICY_SET, "--command-id", "command_policy"],
      [
        "node",
        "update",
        "policy",
        "set",
        "sometimes",
        "--expected-revision",
        "0",
      ],
      ["node", "update", "policy", "set", "--expected-revision", "0"],
      [
        "node",
        "update",
        "policy",
        "set",
        "manual",
        "notify",
        "--expected-revision",
        "0",
      ],
      ["node", "update", "policy", "set", "manual", "--expected-revision", "x"],
      ["node", "update", "policy", "show", "manual"],
      ["node", "update", "check", "node-a"],
      ["node", "update", "status", "node-a"],
      ["node", "update", "status", "--now"],
    ].map((argv) => output.run(argv)),
  );
  codes.forEach((code) => {
    assert.equal(code, 64);
  });
  assert.deepEqual(output.requests, []);
});

void test("the update leaves refuse a stray positional and an unknown option before any request", async () => {
  const output = answering({});
  const codes = await Promise.all(
    [
      ["node", "update", "show", "node-a"],
      ["node", "update", "pause", "node-a"],
      ["node", "update", "pause", "--now"],
      ["node", "update", "resume", "--reason", "done"],
      ["node", "update", "rollback", "--dry-run"],
      ["node", "update", "rollback", "node-a", "node-b", "--dry-run"],
      ["node", "update", "rollback", "node-a", "--dry-run", "--yes"],
      ["node", "update", "apply", "--dry-run"],
      ["node", "update", "apply", "node-a", "node-b", "--dry-run"],
      ["node", "update", "apply", "node-a", "--dry-run", "--yes"],
    ].map((argv) => output.run(argv)),
  );
  codes.forEach((code) => {
    assert.equal(code, 64);
  });
  assert.deepEqual(output.requests, []);
});

void test("node update rollback --dry-run previews, writes nothing and keeps the proof out of text", async () => {
  const json = answering(preview);
  assert.equal(
    await json.run(["--json", ...ROLLBACK, ...WITH_ID, "--dry-run"]),
    0,
  );
  assert.deepEqual(json.requests, [
    {
      method: "node.update.rollback.preview",
      parameters: { commandId: "command_rollback", node: "node-a" },
    },
  ]);
  assert.ok(json.stdout.join("").includes(proof));
  const text = answering(preview);
  assert.equal(await text.run([...ROLLBACK, ...WITH_ID, "--dry-run"]), 0);
  assert.equal(text.stdout.join("").includes(proof), false);
  assert.match(text.stdout.join(""), /roll node-a back from 1\.4\.0/u);
  assert.match(text.stdout.join(""), /restores the database backup/u);
  assert.deepEqual(text.methods(), ["node.update.rollback.preview"]);
});

void test("node update rollback asks first, then confirms the preview it showed", async () => {
  const output = rollbackNode({ prompt: "y" });
  assert.equal(await output.run([...ROLLBACK, ...WITH_ID]), 0);
  assert.deepEqual(output.methods(), [
    "node.update.rollback.preview",
    "node.update.rollback.confirm",
  ]);
  assert.deepEqual(output.requests[1]?.parameters, confirmation);
  assert.match(output.stdout.join(""), /roll node-a back from 1\.4\.0/u);
  assert.match(output.stdout.join(""), /Receipt: +receipt_rollback/u);
  assert.match(output.stdout.join(""), /even while updates are paused/u);
});

void test("node update rollback changes nothing when the person declines", async () => {
  const output = rollbackNode({ prompt: "n" });
  assert.equal(await output.run([...ROLLBACK, ...WITH_ID]), 1);
  assert.deepEqual(output.methods(), ["node.update.rollback.preview"]);
});

void test("node update rollback --yes confirms the digest and proof the preview returned", async () => {
  const output = rollbackNode();
  assert.equal(await output.run([...ROLLBACK, ...WITH_ID, "--yes"]), 0);
  assert.deepEqual(output.methods(), [
    "node.update.rollback.preview",
    "node.update.rollback.confirm",
  ]);
  assert.deepEqual(output.requests[1]?.parameters, confirmation);
});

void test("node update rollback --confirm-stdin confirms the piped preview and previews nothing", async () => {
  const output = answering(confirmed, { input: preview });
  assert.equal(
    await output.run(["node", "update", "rollback", "--confirm-stdin"]),
    0,
  );
  assert.deepEqual(output.requests, [
    { method: "node.update.rollback.confirm", parameters: confirmation },
  ]);
});

void test("node update rollback refuses a piped preview of another action", async () => {
  const output = answering(confirmed, {
    input: { method: "node.reach.preview", proof },
  });
  assert.equal(
    await output.run(["node", "update", "rollback", "--confirm-stdin"]),
    64,
  );
  assert.deepEqual(output.requests, []);
});

void test("node update rollback without a confirmation flag and without a person is refused before any request", async () => {
  const output = rollbackNode();
  assert.equal(await output.run([...ROLLBACK, ...WITH_ID]), 64);
  assert.match(output.stderr.join(""), NO_PERSON);
  const json = rollbackNode({ prompt: "y" });
  assert.equal(await json.run(["--json", ...ROLLBACK, ...WITH_ID]), 64);
  assert.match(json.stderr.join(""), NO_PERSON);
  assert.deepEqual([...output.requests, ...json.requests], []);
});

void test("node update rollback reports a Node that refuses the preview or the confirmation", async () => {
  const refusal = {
    error: {
      code: "storage_conflict",
      message: "A repair is open.",
      retryable: false,
    },
    ok: false,
  } as const;
  const refusedPreview = fixture(() => refusal, { prompt: "y" });
  assert.notEqual(await refusedPreview.run([...ROLLBACK, ...WITH_ID]), 0);
  assert.match(refusedPreview.stderr.join(""), /A repair is open\./u);
  assert.deepEqual(refusedPreview.methods(), ["node.update.rollback.preview"]);
  const refusedConfirm = fixture(
    (method) =>
      method === "node.update.rollback.preview"
        ? { ok: true, result: preview }
        : refusal,
    { prompt: "y" },
  );
  assert.notEqual(await refusedConfirm.run([...ROLLBACK, ...WITH_ID]), 0);
  assert.match(refusedConfirm.stderr.join(""), /A repair is open\./u);
  assert.match(refusedConfirm.stderr.join(""), /command_rollback/u);
});

const applyPreview = {
  ...preview,
  commandId: "command_apply",
  method: "node.update.apply.preview",
  to: "1.5.0",
} as const;
const applyConfirmation = {
  ...confirmation,
  commandId: "command_apply",
  to: "1.5.0",
} as const;
const applied = {
  ...confirmed,
  method: "node.update.apply.confirm",
  receiptId: "receipt_apply",
  to: "1.5.0",
} as const;
const APPLY = ["node", "update", "apply", "node-a"] as const;
const APPLY_ID = ["--command-id", "command_apply"] as const;

/** A Node that answers an update's preview, then its confirmation. */
const applyNode = (options?: Parameters<typeof fixture>[1]) =>
  fixture(
    (method) => ({
      ok: true,
      result: method === "node.update.apply.preview" ? applyPreview : applied,
    }),
    options,
  );

void test("node update apply --dry-run previews, writes nothing and keeps the proof out of text", async () => {
  const json = answering(applyPreview);
  assert.equal(
    await json.run(["--json", ...APPLY, ...APPLY_ID, "--dry-run"]),
    0,
  );
  assert.deepEqual(json.requests, [
    {
      method: "node.update.apply.preview",
      parameters: { commandId: "command_apply", node: "node-a" },
    },
  ]);
  assert.ok(json.stdout.join("").includes(proof));
  const text = answering(applyPreview);
  assert.equal(await text.run([...APPLY, ...APPLY_ID, "--dry-run"]), 0);
  assert.equal(text.stdout.join("").includes(proof), false);
  assert.match(
    text.stdout.join(""),
    /install 1\.5\.0 on node-a, which runs 1\.4\.0, at the next update run/u,
  );
  assert.match(text.stdout.join(""), /still names that release/u);
  assert.deepEqual(text.methods(), ["node.update.apply.preview"]);
});

void test("node update apply asks first, then confirms the preview it showed", async () => {
  const output = applyNode({ prompt: "y" });
  assert.equal(await output.run([...APPLY, ...APPLY_ID]), 0);
  assert.deepEqual(output.methods(), [
    "node.update.apply.preview",
    "node.update.apply.confirm",
  ]);
  assert.deepEqual(output.requests[1]?.parameters, applyConfirmation);
  assert.match(output.stdout.join(""), /Receipt: +receipt_apply/u);
  assert.match(
    output.stdout.join(""),
    /install 1\.5\.0 on node-a, which runs 1\.4\.0; the next update run carries it out unless updates are paused/u,
  );
});

void test("node update apply changes nothing when the person declines", async () => {
  const output = applyNode({ prompt: "n" });
  assert.equal(await output.run([...APPLY, ...APPLY_ID]), 1);
  assert.deepEqual(output.methods(), ["node.update.apply.preview"]);
});

void test("node update apply --yes confirms the digest, proof and release the preview returned", async () => {
  const output = applyNode();
  assert.equal(await output.run([...APPLY, ...APPLY_ID, "--yes"]), 0);
  assert.deepEqual(output.methods(), [
    "node.update.apply.preview",
    "node.update.apply.confirm",
  ]);
  assert.deepEqual(output.requests[1]?.parameters, applyConfirmation);
});

void test("node update apply --confirm-stdin confirms the piped preview and previews nothing", async () => {
  const output = answering(applied, { input: applyPreview });
  assert.equal(
    await output.run(["node", "update", "apply", "--confirm-stdin"]),
    0,
  );
  assert.deepEqual(output.requests, [
    { method: "node.update.apply.confirm", parameters: applyConfirmation },
  ]);
});

void test("node update apply refuses a piped rollback preview and a preview without its release", async () => {
  const rollback = answering(applied, { input: preview });
  assert.equal(
    await rollback.run(["node", "update", "apply", "--confirm-stdin"]),
    64,
  );
  const unnamed = answering(applied, {
    input: { ...applyPreview, to: undefined },
  });
  assert.equal(
    await unnamed.run(["node", "update", "apply", "--confirm-stdin"]),
    64,
  );
  assert.deepEqual([...rollback.requests, ...unnamed.requests], []);
});

void test("node update apply without a confirmation flag and without a person is refused before any request", async () => {
  const output = applyNode();
  assert.equal(await output.run([...APPLY, ...APPLY_ID]), 64);
  assert.match(output.stderr.join(""), NO_PERSON);
  const json = applyNode({ prompt: "y" });
  assert.equal(await json.run(["--json", ...APPLY, ...APPLY_ID]), 64);
  assert.match(json.stderr.join(""), NO_PERSON);
  assert.deepEqual([...output.requests, ...json.requests], []);
});

void test("node update apply reports a Node that refuses the preview or the confirmation", async () => {
  const refusal = {
    error: {
      code: "storage_conflict",
      message: "Updates are paused; resume updates first.",
      retryable: false,
    },
    ok: false,
  } as const;
  const refusedPreview = fixture(() => refusal, { prompt: "y" });
  assert.notEqual(await refusedPreview.run([...APPLY, ...APPLY_ID]), 0);
  assert.match(refusedPreview.stderr.join(""), /resume updates first/u);
  assert.deepEqual(refusedPreview.methods(), ["node.update.apply.preview"]);
  const refusedConfirm = fixture(
    (method) =>
      method === "node.update.apply.preview"
        ? { ok: true, result: applyPreview }
        : refusal,
    { prompt: "y" },
  );
  assert.notEqual(await refusedConfirm.run([...APPLY, ...APPLY_ID]), 0);
  assert.match(refusedConfirm.stderr.join(""), /resume updates first/u);
  assert.match(refusedConfirm.stderr.join(""), /command_apply/u);
});
