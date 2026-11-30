import assert from "node:assert/strict";
import test from "node:test";

import { EXECUTOR_IDS } from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import { TestClock } from "effect/testing";

import { type CliIo, makeCli } from "../../index.js";
import { makeTestCli, testEnvironment } from "../../testing/cli.js";
import {
  ACCOUNT_ROOT,
  executorsReport,
  FIRST_ACCOUNT,
  SECOND_ACCOUNT,
  STALE_ACCOUNT,
  UNREAD_ACCOUNT,
} from "../../testing/executors.js";
import {
  absentNodeConnector,
  type ScriptedAnswer,
  scriptedCall,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../../testing/scripted-node.js";

const field = (value: unknown, name: string): unknown =>
  Reflect.get(new Object(value), name);

/** A Node that lists the fixture's executors and refuses an executor it does not register. */
/** The executors a scripted Node reports. */
type Report = readonly { readonly executor: string }[];

const nodeAnswer =
  (report: Report) =>
  (payload: unknown): ScriptedAnswer => {
    if (field(payload, "method") === "connection.executors.list")
      return {
        ok: true,
        result: { executors: report, method: "connection.executors.list" },
      };
    const executor = report.find(
      ({ executor: id }) =>
        id === field(field(payload, "parameters"), "executor"),
    );
    return executor === undefined
      ? {
          error: {
            code: "resource_not_found",
            message:
              "The unknown-executor executor is not registered on this node.",
            retryable: false,
          },
          ok: false,
        }
      : { ok: true, result: { executor, method: "connection.executors.show" } };
  };

/** The fixed time the Node reports as of and the CLI's test clock reads. */
const NOW = Date.parse("2026-11-19T10:00:00.000Z");

/** Runs one invocation with the clock at `NOW` against a Node that reports `report`: its exit code, requests and output. */
const run = (
  argv: readonly string[],
  report: Report = executorsReport(NOW),
) => {
  const requests: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  };
  const cli = makeCli(
    scriptedDependencies(absentNodeConnector, {
      call: scriptedCall(nodeAnswer(report), requests),
    }),
  );
  return Effect.runPromise(
    TestClock.setTime(NOW).pipe(
      Effect.andThen(cli(argv, "0.0.0", io)),
      Effect.provide(testEnvironment([])),
      Effect.provide(TestClock.layer()),
      Effect.map((code) => ({
        code,
        requests,
        stderr: stderr.join(""),
        stdout: stdout.join(""),
      })),
    ),
  );
};

/** How fresh each of the codex accounts' readings is, in the order the fixture lists them. */
const STATES = ["live", "unknown", "stale", "unknown"] as const;

/** The fixture as the CLI prints it: an account's config root keeps its kind and loses its path, and each account gains the state of its reading. */
const redacted = (now: number) =>
  executorsReport(now).map((entry) => ({
    ...entry,
    connections: entry.connections.map((item, index) => ({
      ...item,
      connection: {
        ...item.connection,
        configRoot: { kind: item.connection.configRoot.kind },
      },
      usageState: STATES[index],
    })),
  }));

const readTime = (now: number, agoMs: number) =>
  new Date(now - agoMs).toISOString().slice(0, 16);

void test("executors list reports every account of each executor with its login, usage, the state of its reading and models, and no path", async () => {
  const listed = await run(["--json", "executors", "list"]);
  assert.equal(listed.code, 0);
  assert.deepEqual(listed.requests, [
    { method: "connection.executors.list", parameters: {} },
  ]);
  assert.deepEqual(JSON.parse(listed.stdout).result, {
    command: "connection.executors.list",
    result: { executors: redacted(NOW), method: "connection.executors.list" },
  });
  assert.equal(listed.stdout.includes(ACCOUNT_ROOT), false);
});

/** An account as `--json` prints it, with the parts these tests read. */
type PrintedAccount = {
  readonly connection: {
    readonly connectionId: string;
    readonly usage?: { readonly windows: readonly unknown[] };
  };
  readonly usageState: string;
};

/** The first executor's account `connectionId` out of `executors list --json`. */
const printedAccount = (stdout: string, connectionId: string) => {
  const printed = JSON.parse(stdout) as {
    readonly result: {
      readonly result: {
        readonly executors: readonly {
          readonly connections: readonly PrintedAccount[];
        }[];
      };
    };
  };
  const account = printed.result.result.executors[0]?.connections.find(
    (item) => item.connection.connectionId === connectionId,
  );
  assert.ok(account);
  return account;
};

void test("an account the adapter never read reports no usage and no number", async () => {
  const listed = await run(["--json", "executors", "list"]);
  const unread = printedAccount(listed.stdout, UNREAD_ACCOUNT);
  assert.equal(unread.usageState, "unknown");
  assert.equal(Object.hasOwn(unread.connection, "usage"), false);
  const signedOut = printedAccount(listed.stdout, SECOND_ACCOUNT);
  assert.equal(signedOut.usageState, "unknown");
  assert.deepEqual(signedOut.connection.usage?.windows, []);
});

void test("executors list prints one line per account, dates each reading and keeps an executor without an account", async () => {
  const listed = await run(["executors", "list"]);
  assert.equal(listed.code, 0);
  assert.match(
    listed.stdout,
    /^EXECUTOR +CONNECTION +NAME +STATE +LOGIN +USAGE +MODELS$/mu,
  );
  assert.match(
    listed.stdout,
    new RegExp(
      `^${EXECUTOR_IDS.codex} +${FIRST_ACCOUNT} +account-a +enabled +signed-in +5h 42% resets 2026-11-19T15:00Z +-$`,
      "mu",
    ),
  );
  assert.match(
    listed.stdout,
    new RegExp(
      `^${EXECUTOR_IDS.codex} +${SECOND_ACCOUNT} +account-b +disabled +signed-out +unknown: Signed out\\. +-$`,
      "mu",
    ),
  );
  assert.match(
    listed.stdout,
    new RegExp(
      `^${EXECUTOR_IDS.codex} +${STALE_ACCOUNT} +account-c +enabled +signed-in +5h 80% resets 2026-11-19T15:00Z \\(stale, read ${readTime(NOW, 3_600_000)}Z\\) +-$`,
      "mu",
    ),
  );
  assert.match(
    listed.stdout,
    new RegExp(
      `^${EXECUTOR_IDS.codex} +${UNREAD_ACCOUNT} +account-d +enabled +unknown +unknown +-$`,
      "mu",
    ),
  );
  assert.match(
    listed.stdout,
    new RegExp(`^${EXECUTOR_IDS.claudeCode} +-( +-)+$`, "mu"),
  );
  assert.equal(listed.stdout.includes(ACCOUNT_ROOT), false);
});

void test("executors show names an executor's capabilities and its accounts", async () => {
  const json = await run(["--json", "executors", "show", EXECUTOR_IDS.codex]);
  assert.equal(json.code, 0);
  assert.deepEqual(json.requests, [
    {
      method: "connection.executors.show",
      parameters: { executor: EXECUTOR_IDS.codex },
    },
  ]);
  assert.deepEqual(JSON.parse(json.stdout).result, {
    command: "connection.executors.show",
    result: { executor: redacted(NOW)[0], method: "connection.executors.show" },
  });
  assert.equal(json.stdout.includes(ACCOUNT_ROOT), false);
  const text = await run(["executors", "show", EXECUTOR_IDS.codex]);
  assert.match(
    text.stdout,
    new RegExp(`^Executor: +${EXECUTOR_IDS.codex}$`, "mu"),
  );
  assert.match(
    text.stdout,
    /^Capabilities: +contextHandoff, fork, turnStart$/mu,
  );
  [FIRST_ACCOUNT, SECOND_ACCOUNT, STALE_ACCOUNT, UNREAD_ACCOUNT].forEach(
    (account) => {
      assert.match(
        text.stdout,
        new RegExp(`^${EXECUTOR_IDS.codex} +${account} `, "mu"),
      );
    },
  );
});

void test("--refresh asks the Node to read each vendor now, on list and on show, and a plain read asks for nothing", async () => {
  const refreshed = await Promise.all([
    run(["--json", "executors", "list", "--refresh"]),
    run(["--json", "executors", "show", EXECUTOR_IDS.codex, "--refresh"]),
  ]);
  assert.deepEqual(
    refreshed.map(({ code, requests }) => [code, requests]),
    [
      [
        0,
        [
          {
            method: "connection.executors.list",
            parameters: { refresh: true },
          },
        ],
      ],
      [
        0,
        [
          {
            method: "connection.executors.show",
            parameters: { executor: EXECUTOR_IDS.codex, refresh: true },
          },
        ],
      ],
    ],
  );
  const plain = await run(["--json", "executors", "list"]);
  assert.deepEqual(plain.requests, [
    { method: "connection.executors.list", parameters: {} },
  ]);
});

void test("executors show says why an executor cannot run a Session, and prints nothing for one that can", async () => {
  const reason =
    "No executable pi was found on the Node's PATH for the pi integration.";
  const report = [
    ...executorsReport(NOW),
    {
      capabilities: ["turnStart" as const],
      connections: [],
      executor: EXECUTOR_IDS.pi,
      unavailable: { reason },
    },
  ];
  const json = await run(
    ["--json", "executors", "show", EXECUTOR_IDS.pi],
    report,
  );
  assert.equal(json.code, 0, json.stderr);
  assert.deepEqual(
    field(
      field(field(JSON.parse(json.stdout), "result"), "result"),
      "executor",
    ),
    report.at(-1),
  );
  const text = await run(["executors", "show", EXECUTOR_IDS.pi], report);
  assert.match(text.stdout, new RegExp(`^Unavailable: +${reason}$`, "mu"));
  const available = await run(
    ["executors", "show", EXECUTOR_IDS.codex],
    report,
  );
  assert.doesNotMatch(available.stdout, /Unavailable/u);
});

void test("executors show reports an executor the Node does not register", async () => {
  const missing = await run(["executors", "show", "unknown-executor"]);
  assert.notEqual(missing.code, 0);
  assert.match(
    missing.stderr,
    /The unknown-executor executor is not registered on this node\./u,
  );
});

void test("executors list and show refuse a wrong number of arguments or an unknown flag before any request", async () => {
  const runs = await Promise.all([
    run(["executors", "list", "extra"]),
    run(["executors", "list", "--force"]),
    run(["executors", "show"]),
    run(["executors", "show", EXECUTOR_IDS.codex, "extra"]),
    run(["executors", "show", EXECUTOR_IDS.codex, "--force"]),
  ]);
  assert.deepEqual(
    runs.map(({ code, requests }) => [code, requests]),
    [
      [64, []],
      [64, []],
      [64, []],
      [64, []],
      [64, []],
    ],
  );
});

const item = (
  harnessId: string,
  displayName: string,
  observed: Readonly<Record<string, unknown>>,
) => ({
  authorized: false,
  displayName,
  harnessId,
  selected: false,
  ...observed,
});

/** The Node's five-item catalog, with every status once and `detected` twice. */
const INVENTORY = {
  items: [
    item("codex", "Codex", { detected: true, status: "detected" }),
    item("cursor", "Cursor", {
      detected: false,
      reason: "executable_not_found",
      status: "not_detected",
    }),
    item("grok", "Grok", {
      detected: false,
      reason: "platform_unsupported",
      status: "unsupported",
    }),
    item("mistral-vibe", "Mistral Vibe", {
      detected: false,
      reason: "permission_denied",
      status: "indeterminate",
    }),
    item("pi", "Pi", { detected: true, status: "detected" }),
  ],
  method: "harness.installed.list",
  schemaVersion: 2,
};

const LISTED: ScriptedAnswer = { ok: true, result: INVENTORY };
const REFUSED: ScriptedAnswer = {
  error: {
    code: "role_denied",
    message: "This role may not read the installed harnesses.",
    retryable: false,
  },
  ok: false,
};

/** The CLI's own dependencies over a scripted Node, or over no Node at all. */
const runDetect = async (argv: readonly string[], answer?: ScriptedAnswer) => {
  const requests: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await makeTestCli(
    scriptedDependencies(
      answer === undefined
        ? absentNodeConnector
        : scriptedConnector(
            scriptedConnection(scriptedTransport(() => answer, requests)),
          ),
    ),
  )(argv, "0.0.0", {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  });
  return { code, requests, stderr: stderr.join(""), stdout: stdout.join("") };
};

void test("executors detect --json prints the Node's inventory unchanged, from one request with empty parameters", async () => {
  const detected = await runDetect(["--json", "executors", "detect"], LISTED);
  assert.equal(detected.code, 0);
  assert.deepEqual(detected.requests, [
    { method: "harness.installed.list", parameters: {} },
  ]);
  assert.deepEqual(JSON.parse(detected.stdout).result, {
    command: "harness.installed.list",
    result: INVENTORY,
  });
  assert.equal(detected.stderr, "");
});

void test("executors detect prints one row per harness with its status, and the reason of one the Node did not detect", async () => {
  const detected = await runDetect(["executors", "detect"], LISTED);
  assert.equal(detected.code, 0);
  assert.deepEqual(
    detected.stdout
      .trimEnd()
      .split("\n")
      .map((line) => line.split(/ {2,}/u)),
    [
      ["HARNESS", "STATUS", "REASON"],
      ["codex", "detected", "-"],
      ["cursor", "not_detected", "executable_not_found"],
      ["grok", "unsupported", "platform_unsupported"],
      ["mistral-vibe", "indeterminate", "permission_denied"],
      ["pi", "detected", "-"],
    ],
  );
});

void test("executors detect refuses an argument or a flag before any request", async () => {
  const runs = await Promise.all([
    runDetect(["executors", "detect", "extra"], LISTED),
    runDetect(["executors", "detect", "--refresh"], LISTED),
  ]);
  assert.deepEqual(
    runs.map(({ code, requests, stdout }) => [code, requests, stdout]),
    [
      [64, [], ""],
      [64, [], ""],
    ],
  );
});

void test("executors detect reports an unreachable Node as unavailable, with nothing on stdout", async () => {
  const absent = await runDetect(["--json", "executors", "detect"]);
  assert.equal(absent.code, 69);
  assert.equal(absent.stdout, "");
  const failure = JSON.parse(absent.stderr) as {
    readonly error: { readonly code: string };
    readonly ok: boolean;
  };
  assert.deepEqual(
    [failure.ok, failure.error.code],
    [false, "node_unavailable"],
  );
});

void test("executors detect passes the Node's refusal on with its exit code", async () => {
  const refused = await runDetect(["--json", "executors", "detect"], REFUSED);
  assert.equal(refused.code, 77);
  assert.equal(refused.stdout, "");
  assert.match(refused.stderr, /"code":"role_denied"/u);
});
