import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { pick } from "../nodes/json.mjs";
import { labNodePaths, planLab } from "../nodes/record.mjs";

import { runSmoke } from "./smoke.mjs";

const gatewayHost = "gateway.example.invalid";
const keyCommand = "/private/key-command-path";
const sentinel = "sentinel-lab-key-0123456789abcdef";

const configuration = {
  claudeModel: "claude-model",
  codexModel: "codex-model",
  gatewayUrl: `https://${gatewayHost}:8443`,
  keyCommand,
};

/** @param {unknown} result */
const succeeded = (result) => ({
  status: 0,
  value: { ok: true, result: { command: "test", result } },
});

/** A `session turn wait` answer: the exit status and its JSON. @param {number} status @param {unknown} result */
const waited = (status, result) => ({
  status,
  value: succeeded(result).value,
});

/** @param {number} status @param {string} code */
const failed = (status, code) => ({
  status,
  value: {
    error: { code, message: `${code} message`, retryable: false },
    ok: false,
  },
});

/**
 * @typedef {Readonly<{
 *   approved: ReadonlySet<string>;
 *   create?: (executor: string) => Readonly<{ status: number; value: unknown }> | undefined;
 *   session?: Readonly<Record<string, string>>;
 *   show: (executor: string) => unknown;
 *   wait: (executor: string) => Readonly<{ status: number; value: unknown }>;
 * }>} Script
 */

/** @type {Script} */
const happyScript = {
  approved: new Set(["claude-code", "codex"]),

  show: () => ({
    state: "completed",
    tokenUsage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
  }),
  wait: () => waited(0, { satisfied: true }),
};

/** @typedef {Readonly<{ arguments_: ReadonlyArray<string>; executors: Map<string, string>; node: import("../nodes/record.mjs").LabNode; script: Script }>} Call */

/** @param {Call} call */
const answerCreate = ({ arguments_, executors, node, script }) => {
  const executor = arguments_[arguments_.indexOf("--executor") + 1] ?? "";
  const refusal = script.create?.(executor);
  if (refusal !== undefined) return refusal;
  const turnId = `turn_${node.name}_${executor}`;
  executors.set(turnId, executor);
  const sessionId = `session_${node.name}_${executor}`;
  return succeeded({ items: [{ sessionId, stage: "sent", turnId }] });
};

/** @param {Call} call */
const answerTurn = ({ arguments_, executors, script }) => {
  const executor = executors.get(arguments_[3] ?? "") ?? "";
  return arguments_[2] === "wait"
    ? script.wait(executor)
    : succeeded({ turn: script.show(executor) });
};

/** @type {ReadonlyMap<string, (call: Call) => Readonly<{ status: number; value: unknown }>>} */
const answers = new Map([
  [
    "integration status",
    ({ arguments_, script }) =>
      succeeded({
        items: [
          { authorizationAvailable: script.approved.has(arguments_[2] ?? "") },
        ],
      }),
  ],
  [
    "project register",
    ({ node }) => succeeded({ projectId: `project_${node.name}` }),
  ],
  ["session create", answerCreate],
  [
    "session show",
    ({ script }) =>
      succeeded({
        session: {
          createdAt: "2026-10-23T10:00:00.000Z",
          revision: "7",
          updatedAt: "2026-10-23T10:00:01.500Z",
          ...script.session,
        },
      }),
  ],
  ["session stop", () => succeeded({ state: "stopped" })],
  ["session turn", answerTurn],
]);

/**
 * A scripted CLI: what each command answers, and every call it received.
 * @param {Partial<Script>} [overrides]
 */
const scriptedCli = (overrides = {}) => {
  const script = { ...happyScript, ...overrides };
  /** @type {Array<ReadonlyArray<string>>} */
  const calls = [];
  const executors = new Map();
  /** @type {import("../nodes/cli.mjs").Cli} */
  const cli = (node, arguments_) => {
    calls.push(arguments_);
    const handler = answers.get(arguments_.slice(0, 2).join(" "));
    return handler === undefined
      ? failed(64, "unknown_command")
      : handler({ arguments_, executors, node, script });
  };
  return { calls, cli };
};

/** A clock that moves one second per reading. */
const steppingClock = () => {
  const state = { ticks: 0 };
  return () => new Date(Date.UTC(2026, 9, 23, 10, 0, state.ticks++));
};

/** @param {string} directory */
const readResults = (directory) =>
  readFileSync(join(directory, "results.ndjson"), "utf8")
    .trim()
    .split("\n")
    .map((line) => /** @type {unknown} */ (JSON.parse(line)));

/** A checkout folder in a new private folder, since the lab refuses a checkout under a folder anyone can write, such as /tmp. @param {import("node:test").TestContext} t */
const sandboxRoot = (t) => {
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "maia-smoke-test-")));
  t.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  const root = join(sandbox, "checkout");
  mkdirSync(root);
  return root;
};

/** @param {string} root @param {number} count */
const labNodes = (root, count) =>
  planLab({ count, root, tmpdir: "/tmp" }).nodes;

/**
 * Runs the smoke scenario against a scripted CLI in a sandbox.
 * @param {import("node:test").TestContext} t @param {Partial<Script>} [overrides] @param {number} [count]
 */
const smoke = (t, overrides = {}, count = 1) => {
  const root = sandboxRoot(t);
  const { calls, cli } = scriptedCli(overrides);
  const summary = runSmoke({
    cli,
    configuration,
    nodes: labNodes(root, count),
    now: steppingClock(),
    root,
  });
  return { calls, results: readResults(summary.directory), root, summary };
};

/** @param {ReadonlyArray<unknown>} results @param {string} key */
const column = (results, key) => results.map((result) => pick(result, key));

void test("passes both executors on every Node", (t) => {
  const { results, summary } = smoke(t, {}, 2);
  assert.equal(summary.passed, 4);
  assert.equal(summary.total, 4);
  assert.deepEqual(column(results, "node"), ["1", "1", "2", "2"]);
  assert.deepEqual(column(results, "executor"), [
    "codex-cli",
    "claude-code",
    "codex-cli",
    "claude-code",
  ]);
});

void test("records IDs, durations and tokens for a passed case", (t) => {
  const { results } = smoke(t);
  const [first] = results;
  assert.equal(pick(first, "status"), "passed");
  assert.equal(pick(first, "sessionId"), "session_1_codex-cli");
  assert.equal(pick(first, "turnId"), "turn_1_codex-cli");
  assert.equal(pick(first, "projectId"), "project_1");
  assert.equal(pick(first, "nodeDurationMilliseconds"), 1500);
  assert.equal(typeof pick(first, "wallClockMilliseconds"), "number");
  assert.deepEqual(pick(first, "tokens"), {
    inputTokens: 10,
    outputTokens: 20,
    totalTokens: 30,
  });
});

void test("creates Sessions that cannot write, through the lab gateway", (t) => {
  const { calls, root } = smoke(t);
  const create = calls.find(
    (call) => call.slice(0, 2).join(" ") === "session create",
  );
  assert.deepEqual(create?.slice(0, 10), [
    "session",
    "create",
    "--project",
    "project_1",
    "--connection",
    "lab",
    "--executor",
    "codex-cli",
    "--model",
    "codex-model",
  ]);
  assert.ok(!calls.some((call) => call.includes("--base")));
  assert.ok(existsSync(join(labNodePaths(root, "1").fixture, ".git")));
});

void test("the Project is the generated fixture: one fixed registration, no lookup by name", (t) => {
  const { calls, root } = smoke(t);
  const registrations = calls.filter(
    (call) => call.slice(0, 2).join(" ") === "project register",
  );
  assert.deepEqual(registrations, [
    [
      "project",
      "register",
      labNodePaths(root, "1").fixture,
      "--name",
      "lab-fixture",
      "--command-id",
      `lab-fixture-${labNodes(root, 1)[0]?.profile ?? ""}`,
    ],
  ]);
  assert.ok(!calls.some((call) => call[0] === "project" && call[1] === "list"));
});

void test("a failed fixture registration blocks every case of the Node", (t) => {
  const root = sandboxRoot(t);
  const { calls, cli } = scriptedCli();
  const summary = runSmoke({
    cli: (node, arguments_) =>
      arguments_[1] === "register"
        ? failed(1, "storage_conflict")
        : cli(node, arguments_),
    configuration,
    nodes: labNodes(root, 1),
    now: steppingClock(),
    root,
  });
  assert.equal(summary.blocked, 2);
  assert.match(
    String(pick(readResults(summary.directory)[0], "reason")),
    /project register exit 1 storage_conflict/u,
  );
  assert.ok(!calls.some((call) => call[1] === "create"));
});

void test("makes no gateway call of its own: every call goes through a Session command", (t) => {
  const { calls } = smoke(t);
  assert.deepEqual([...new Set(calls.map((call) => call[0]))].sort(), [
    "integration",
    "project",
    "session",
  ]);
});

void test("stops each Session once its turn settled", (t) => {
  const { calls } = smoke(t);
  const names = calls.map((call) => call.slice(0, 3).join(" "));
  assert.deepEqual(
    calls.filter((call) => call[1] === "stop"),
    [
      ["session", "stop", "session_1_codex-cli", "--expected-revision", "7"],
      ["session", "stop", "session_1_claude-code", "--expected-revision", "7"],
    ],
  );
  assert.ok(
    names.indexOf("session stop session_1_codex-cli") >
      names.indexOf("session turn wait"),
  );
});

void test("evidence holds no key, gateway host or key command path", (t) => {
  const { summary } = smoke(t, {}, 2);
  readdirSync(summary.directory).forEach((name) => {
    const text = readFileSync(join(summary.directory, name), "utf8");
    [gatewayHost, keyCommand, sentinel].forEach((secret) => {
      assert.ok(!text.includes(secret), `${name} holds ${secret}`);
    });
  });
});

/**
 * The evidence of a run in which one command fails with a message that names
 * the gateway host and the key command path.
 * @param {import("node:test").TestContext} t @param {string} command
 */
const leakyEvidence = (t, command) => {
  const root = sandboxRoot(t);
  const { cli } = scriptedCli();
  const leak = {
    error: {
      code: "leaky_code",
      message: `${gatewayHost} ${keyCommand}`,
      retryable: false,
    },
    ok: false,
  };
  const summary = runSmoke({
    cli: (node, arguments_) =>
      arguments_.slice(0, 2).join(" ") === command
        ? { status: 1, value: leak }
        : cli(node, arguments_),
    configuration,
    nodes: labNodes(root, 1),
    now: steppingClock(),
    root,
  });
  return readFileSync(join(summary.directory, "results.ndjson"), "utf8");
};

void test("evidence holds the code of a failed command, never its message", (t) => {
  ["project register", "session create", "session turn"].forEach((command) => {
    const evidence = leakyEvidence(t, command);
    assert.ok(evidence.includes("leaky_code"), command);
    [gatewayHost, keyCommand].forEach((secret) => {
      assert.ok(!evidence.includes(secret), `${command} leaks ${secret}`);
    });
  });
});

void test("writes the manifest before the first call", (t) => {
  const root = sandboxRoot(t);
  const { cli } = scriptedCli();
  const lab = join(root, ".artifacts", "lab");
  /** @type {Array<boolean>} */
  const manifestFirst = [];
  runSmoke({
    cli: (node, arguments_) => {
      const [run = ""] = readdirSync(lab);
      manifestFirst.push(
        existsSync(join(lab, run, "manifest.json")) &&
          !existsSync(join(lab, run, "results.ndjson")),
      );
      return cli(node, arguments_);
    },
    configuration,
    nodes: labNodes(root, 1),
    root,
  });
  assert.equal(manifestFirst[0], true);
});

void test("the manifest holds the summary, the bounds and the cleanup", (t) => {
  const { summary } = smoke(t);
  const manifest = /** @type {unknown} */ (
    JSON.parse(readFileSync(join(summary.directory, "manifest.json"), "utf8"))
  );
  assert.deepEqual(pick(manifest, "summary"), {
    blocked: 0,
    failed: 0,
    passed: 2,
    total: 2,
  });
  assert.equal(pick(manifest, "bounds", "turnsPerCase"), 1);
  assert.equal(pick(manifest, "cleanup"), "pnpm dev:lab down --purge");
  assert.equal(pick(manifest, "gateway"), undefined);
});

void test("blocks a case whose integration lacks approval and runs the other", (t) => {
  const { calls, results, summary } = smoke(t, {
    approved: new Set(["codex"]),
  });
  assert.deepEqual(
    [summary.blocked, summary.failed, summary.passed],
    [1, 0, 1],
  );
  const [codex, claude] = results;
  assert.equal(pick(codex, "status"), "passed");
  assert.equal(pick(claude, "status"), "blocked");
  assert.match(
    String(pick(claude, "reason")),
    /claude-code integration is not approved/u,
  );
  assert.deepEqual(pick(claude, "sessionId"), {
    unavailable: "no Session was created",
  });
  assert.ok(
    !calls.some((call) => call.includes("claude-code") && call[1] === "create"),
  );
});

void test("an outage when the Session is created blocks the case", (t) => {
  const { results, summary } = smoke(t, {
    create: (executor) =>
      executor === "codex-cli" ? failed(70, "provider_unavailable") : undefined,
  });
  assert.deepEqual(
    [summary.blocked, summary.failed, summary.passed],
    [1, 0, 1],
  );
  assert.equal(pick(results[0], "status"), "blocked");
  assert.match(
    String(pick(results[0], "reason")),
    /session create exit 70 provider_unavailable/u,
  );
});

void test("any other failure when the Session is created fails the case", (t) => {
  const { summary } = smoke(t, {
    create: () => failed(1, "validation_failed"),
  });
  assert.deepEqual([summary.blocked, summary.failed], [0, 2]);
});

/** Codex meets a provider outage; Claude meets a runtime failure. @param {string} executor */
const failureCode = (executor) =>
  executor === "codex-cli" ? "provider_unavailable" : "runtime_failed";

void test("a provider outage blocks a turn; any other failure fails it", (t) => {
  const { results, summary } = smoke(t, {
    wait: (executor) =>
      waited(70, { turns: [{ failure: { code: failureCode(executor) } }] }),
  });
  assert.deepEqual(
    [summary.blocked, summary.failed, summary.passed],
    [1, 1, 0],
  );
  const [codex, claude] = results;
  assert.equal(pick(codex, "status"), "blocked");
  assert.equal(pick(codex, "reason"), "turn failed: provider_unavailable");
  assert.equal(pick(claude, "status"), "failed");
  assert.deepEqual(pick(claude, "tokens"), {
    unavailable: "the Node reported no value for this case",
  });
});

void test("a turn that does not settle fails and is never passed", (t) => {
  const { results, summary } = smoke(t, {
    wait: () => waited(74, { satisfied: false }),
  });
  assert.deepEqual([summary.failed, summary.passed], [2, 0]);
  assert.match(String(pick(results[0], "reason")), /did not settle/u);
});

void test("records unavailable with the reason when the Node reports no usage", (t) => {
  const { results, summary } = smoke(t, {
    session: { createdAt: "unknown" },
    show: () => ({ state: "completed" }),
  });
  assert.equal(summary.passed, 2);
  const unavailable = {
    unavailable: "the Node reported no value for this case",
  };
  assert.deepEqual(pick(results[0], "tokens"), unavailable);
  assert.deepEqual(pick(results[0], "nodeDurationMilliseconds"), unavailable);
});

void test("an evidence folder that links outside the checkout is refused, and nothing is written through it", (t) => {
  const root = sandboxRoot(t);
  const outside = sandboxRoot(t);
  symlinkSync(outside, join(root, ".artifacts"));
  const { cli } = scriptedCli();
  assert.throws(
    () => runSmoke({ cli, configuration, nodes: labNodes(root, 1), root }),
    /symbolic link/u,
  );
  assert.deepEqual(readdirSync(outside), []);
});

void test("an evidence file that is a link is refused, and nothing is written through it", (t) => {
  ["manifest.json", "results.ndjson"].forEach((name) => {
    const root = sandboxRoot(t);
    const target = join(sandboxRoot(t), "target");
    const run = join(
      root,
      ".artifacts",
      "lab",
      "smoke-2026-10-23T10-00-00-000Z",
    );
    mkdirSync(run, { recursive: true });
    symlinkSync(target, join(run, name));
    const { cli } = scriptedCli();
    assert.throws(
      () =>
        runSmoke({
          cli,
          configuration,
          nodes: labNodes(root, 1),
          now: steppingClock(),
          root,
        }),
      /ELOOP/u,
      name,
    );
    assert.equal(existsSync(target), false, name);
  });
});

void test("a fixture folder that links elsewhere is refused before any file is written", (t) => {
  const root = sandboxRoot(t);
  const outside = sandboxRoot(t);
  const { fixture } = labNodePaths(root, "1");
  mkdirSync(join(fixture, ".."), { recursive: true });
  symlinkSync(outside, fixture);
  const { cli } = scriptedCli();
  assert.throws(
    () => runSmoke({ cli, configuration, nodes: labNodes(root, 1), root }),
    /symbolic link/u,
  );
  assert.deepEqual(readdirSync(outside), []);
});
