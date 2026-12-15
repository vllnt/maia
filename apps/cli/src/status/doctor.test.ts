import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type {
  ConnectionDetectResult,
  ConnectionListResult,
  IntegrationStatusAntigravityResult,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";

import {
  type CliDependencies,
  type CliDependencyResolver,
  type CliIo,
  makeCli,
} from "../index.js";
import {
  makeTestCli,
  runtimeRootHome,
  testEnvironment,
} from "../testing/cli.js";
import { NODE_STATUS } from "../testing/node-status.js";

const codex = (
  overrides: Partial<ConnectionDetectResult["executors"][number]>,
): ConnectionDetectResult["executors"][number] => ({
  accountKind: "chatgpt",
  auth: "vendor-login",
  binary: {
    found: true,
    onNodePath: true,
    path: "/usr/local/bin/codex",
    version: "0.160.0",
  },
  executableApproved: true,
  executor: "codex-cli",
  ...overrides,
});

const detected = (
  codexItem: ConnectionDetectResult["executors"][number],
): ConnectionDetectResult => ({
  executors: [
    {
      auth: "unknown",
      binary: { found: false },
      executableApproved: false,
      executor: "claude-code",
    },
    codexItem,
  ],
  method: "connection.detect",
});

const accounts = (
  items: ConnectionListResult["items"],
): ConnectionListResult => ({ items, method: "connection.list" });

const nil: null = JSON.parse("null");

type Listed = ConnectionListResult["items"][number];

/** An account in `connection.list`, by default Codex's system-default one. */
const listed = (overrides: Partial<Listed> = {}): Listed => ({
  configRoot: { kind: "system-default" },
  connectionId: "connection_01",
  createdAt: "2026-01-01T00:00:00.000Z",
  executor: "codex-cli",
  limitedUntil: nil,
  maxConcurrentSessions: 2,
  name: "codex",
  revision: "3",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

/** The list a Node with Codex's system-default account answers. */
const CODEX_LISTED = accounts([listed()]);

const run = async (
  dependencies: Partial<CliDependencies>,
  argv: readonly string[] = ["--json", "doctor"],
) => {
  const stdout: string[] = [];
  const io: CliIo = {
    stderr: constVoid,
    stdout: (text) => stdout.push(text),
  };
  const code = await makeTestCli(dependencies as CliDependencies)(
    argv,
    "1.0.0",
    io,
  );
  return { code, stdout: stdout.join("") };
};

const checksOf = (stdout: string) =>
  (
    JSON.parse(stdout) as {
      readonly result: {
        readonly checks: readonly {
          readonly code: string;
          readonly ok: boolean;
        }[];
      };
    }
  ).result.checks.map((check) => [check.code, check.ok]);

void test("doctor passes when the Node runs and a worker has an account and an approved executable", async () => {
  const { code, stdout } = await run({
    detectConnections: () =>
      Effect.succeed({
        ok: true,
        value: detected(
          codex({
            connection: {
              connectionId: "connection_01",
              name: "codex",
              state: "enabled",
            },
          }),
        ),
      }),
    listConnections: () => Effect.succeed({ ok: true, value: CODEX_LISTED }),
    readStatus: () => Effect.succeed(NODE_STATUS),
  });
  assert.equal(code, 0);
  assert.deepEqual(checksOf(stdout), [
    ["cli", true],
    ["node", true],
    ["claude-code", true],
    ["codex-cli.account", true],
    ["codex-cli.executable", true],
  ]);
});

/** Runs a refused doctor with `home` as its `MAIA_HOME`, never the run's own config. */
const doctorIn = async (home: string, argv: readonly string[]) => {
  const stdout: string[] = [];
  const io: CliIo = { stderr: constVoid, stdout: (text) => stdout.push(text) };
  const node: Partial<CliDependencies> = {
    readStatus: () => Effect.fail(new Error("refused")),
  };
  await Effect.runPromise(
    makeCli(node as CliDependencies)(argv, "1.0.0", io).pipe(
      Effect.provide(testEnvironment([["MAIA_HOME", home]])),
    ),
  );
  return stdout.join("");
};

void test("doctor tells a person the Node's runtime and state folders, and JSON names no path", async () => {
  const empty = await mkdtemp(join(tmpdir(), "maia-doctor-home-"));
  const root = await mkdtemp(join(tmpdir(), "maia-doctor-"));
  const rooted = runtimeRootHome(root);
  try {
    assert.match(
      await doctorIn(empty, ["doctor"]),
      /runtime folder \(this machine\): \S+\n {2}state folder \(this machine\): \S+[/\\]state[/\\][0-9a-f]+\n$/u,
    );
    const folder = `${root}[/\\\\][0-9a-f]+`;
    assert.match(
      await doctorIn(rooted, ["doctor"]),
      new RegExp(
        `runtime folder \\(this machine\\): ${folder}\n {2}state folder \\(this machine\\): ${folder}\n`,
        "u",
      ),
    );
    assert.doesNotMatch(
      await doctorIn(rooted, ["--json", "doctor"]),
      /folder|maia-doctor-/u,
    );
  } finally {
    await Promise.all(
      [empty, root, rooted].map((path) =>
        rm(path, { force: true, recursive: true }),
      ),
    );
  }
});

type Executor = ConnectionDetectResult["executors"][number];

const ENABLED: NonNullable<Executor["connection"]> = {
  connectionId: "connection_01",
  name: "codex",
  state: "enabled",
};

/** A Claude Code the Node found on its PATH, with these fields. */
const claude = (overrides: Partial<Executor> = {}): Executor => ({
  auth: "none",
  binary: {
    found: true,
    onNodePath: true,
    path: "/usr/local/bin/claude",
    version: "2.1.0",
  },
  executableApproved: false,
  executor: "claude-code",
  ...overrides,
});

/** A Claude Code account in `connection.list`, by default one `maia login` made. */
const claudeAccount = (overrides: Partial<Listed> = {}): Listed =>
  listed({
    configRoot: {
      kind: "maia-managed",
      path: "/home/example/.maia/accounts/c1",
    },
    connectionId: "connection_claude",
    executor: "claude-code",
    name: "claude",
    ...overrides,
  });

/** The system-default accounts a Node lists for the Connections detection names. */
const systemAccounts = (items: readonly Executor[]): readonly Listed[] =>
  items.flatMap((item) =>
    item.connection === undefined
      ? []
      : [
          listed({
            connectionId: item.connection.connectionId,
            executor: item.executor,
            name: item.connection.name,
            state: item.connection.state,
          }),
        ],
  );

/** A doctor run whose Node detects this Claude Code and this Codex, and lists these accounts. */
const withExecutors = (
  [claudeItem, codexItem]: readonly [Executor, Executor],
  argv: readonly string[] = ["--json", "doctor"],
  extra: ConnectionListResult["items"] = [],
) =>
  run(
    {
      detectConnections: () =>
        Effect.succeed({
          ok: true,
          value: {
            executors: [claudeItem, codexItem],
            method: "connection.detect",
          },
        }),
      listConnections: () =>
        Effect.succeed({
          ok: true,
          value: accounts([
            ...systemAccounts([claudeItem, codexItem]),
            ...extra,
          ]),
        }),
      readStatus: () => Effect.succeed(NODE_STATUS),
    },
    argv,
  );

void test("doctor passes with Codex alone and reports a signed-out Claude Code as not set up, as setup does", async () => {
  const executors: readonly [Executor, Executor] = [
    claude(),
    codex({ connection: ENABLED }),
  ];
  const json = await withExecutors(executors);
  assert.equal(json.code, 0);
  const result = (
    JSON.parse(json.stdout) as {
      readonly result: { readonly checks: readonly object[] };
    }
  ).result;
  assert.deepEqual(result.checks[2], {
    code: "claude-code",
    detail: "signed out",
    next: "claude auth login, then maia setup",
    ok: true,
    scope: "node",
    state: "not-set-up",
  });
  const text = await withExecutors(executors, ["doctor"]);
  assert.equal(text.code, 0);
  assert.match(
    text.stdout,
    /^Maia doctor ok\n(?:.*\n)* {2}claude-code: not set up \(signed out\); next: claude auth login, then maia setup\n/u,
  );

  const absent = await withExecutors(
    [
      claude({ auth: "unknown", binary: { found: false } }),
      codex({ connection: ENABLED }),
    ],
    ["doctor"],
  );
  assert.equal(absent.code, 0);
  assert.match(
    absent.stdout,
    /claude-code: not set up \(not installed\); next: maia connection install claude-code\n/u,
  );
});

void test("doctor fails when no harness is set up, and names how to set one up", async () => {
  const none = await withExecutors(
    [
      claude({ auth: "unknown", binary: { found: false } }),
      codex({ auth: "unknown", binary: { found: false } }),
    ],
    ["doctor"],
  );
  assert.equal(none.code, 70);
  assert.match(
    none.stdout,
    /worker: failed \(no Claude Code or Codex worker is ready\); next: install Claude Code or Codex, then maia setup\n/u,
  );

  const unset = await withExecutors([claude(), codex({})], ["doctor"]);
  assert.equal(unset.code, 70);
  assert.match(
    unset.stdout,
    /codex-cli: not set up \(no account\); next: maia setup\n/u,
  );
  assert.match(unset.stdout, /worker: failed/u);
});

void test("doctor fails a set-up harness that is signed out or whose executable is not approved, even beside a ready one", async () => {
  const ready = codex({ connection: ENABLED });
  const signedOut = await withExecutors(
    [
      claude({
        connection: { ...ENABLED, name: "claude" },
        executableApproved: true,
      }),
      ready,
    ],
    ["doctor"],
  );
  assert.equal(signedOut.code, 70);
  assert.match(
    signedOut.stdout,
    /claude-code\.account: failed \(signed out\); next: claude auth login\n/u,
  );

  const unapproved = await withExecutors(
    [
      claude({
        auth: "vendor-login",
        connection: { ...ENABLED, name: "claude" },
      }),
      ready,
    ],
    ["doctor"],
  );
  assert.equal(unapproved.code, 70);
  assert.match(
    unapproved.stdout,
    /claude-code\.executable: failed; next: maia integration plan claude-code\n/u,
  );

  const uninstalled = await withExecutors(
    [claude({ auth: "unknown", binary: { found: false } }), ready],
    ["doctor"],
    [claudeAccount()],
  );
  assert.equal(uninstalled.code, 70);
  assert.match(
    uninstalled.stdout,
    /claude-code\.executable: failed \(not installed\); next: maia connection install claude-code, or maia connection disable connection_claude --expected-revision 3\n/u,
  );
});

void test("doctor passes an account maia login made although the CLI's own sign-in is out", async () => {
  const managed = await withExecutors(
    [
      claude({ executableApproved: true }),
      codex({ auth: "unknown", binary: { found: false } }),
    ],
    ["doctor"],
    [claudeAccount()],
  );
  assert.equal(managed.code, 0);
  assert.match(managed.stdout, /claude-code\.account: ok\n/u);
  assert.match(managed.stdout, /claude-code\.executable: ok\n/u);

  const refused = await withExecutors(
    [claude({ executableApproved: true }), codex({ connection: ENABLED })],
    ["doctor"],
    [
      claudeAccount({
        usage: {
          checkedAt: "2026-01-01T00:00:00.000Z",
          unavailable: { reason: "signed_out" },
          windows: [],
        },
      }),
    ],
  );
  assert.equal(refused.code, 70);
  assert.match(
    refused.stdout,
    /claude-code\.account: failed \(signed out\); next: maia login claude\n/u,
  );
});

void test("doctor fails closed when the Node does not list its accounts", async () => {
  const { code, stdout } = await run(
    {
      detectConnections: () =>
        Effect.succeed({ ok: true, value: detected(codex({})) }),
      listConnections: () =>
        Effect.succeed({
          error: {
            code: "node_unavailable",
            message: "The Node refused.",
            retryable: true,
          },
          ok: false,
        }),
      readStatus: () => Effect.succeed(NODE_STATUS),
    },
    ["doctor"],
  );
  assert.equal(code, 70);
  assert.match(stdout, /accounts: failed; next: maia connection list\n/u);
});

void test("doctor names why setup skips a CLI and reports a turned-off account as off", async () => {
  const ready = codex({ connection: ENABLED });
  const unknown = await withExecutors(
    [claude({ auth: "unknown" }), ready],
    ["doctor"],
  );
  assert.equal(unknown.code, 0);
  assert.match(
    unknown.stdout,
    /claude-code: not set up \(sign-in unknown\); next: claude auth status, then maia setup\n/u,
  );

  const off = await withExecutors(
    [claude({ auth: "vendor-login", executableApproved: true }), ready],
    ["doctor"],
    [claudeAccount({ state: "disabled" })],
  );
  assert.equal(off.code, 0);
  assert.match(
    off.stdout,
    /claude-code: not set up \(account off\); next: maia connection enable connection_claude --expected-revision 3\n/u,
  );
});

void test("doctor names the next command for each failure, and stops at an unreachable Node", async () => {
  const missing = await run(
    {
      detectConnections: () =>
        Effect.succeed({
          ok: true,
          value: detected(
            codex({ connection: ENABLED, executableApproved: false }),
          ),
        }),
      listConnections: () => Effect.succeed({ ok: true, value: CODEX_LISTED }),
      readStatus: () => Effect.succeed(NODE_STATUS),
    },
    ["doctor"],
  );
  assert.equal(missing.code, 70);
  assert.match(missing.stdout, /codex-cli\.account: ok\n/u);
  assert.match(
    missing.stdout,
    /codex-cli\.executable: failed; next: maia integration plan codex\n/u,
  );
  assert.match(
    missing.stdout,
    /worker: failed \(no Claude Code or Codex worker is ready\)/u,
  );

  const offline = await run({
    readStatus: () => Effect.fail(new Error("refused")),
  });
  assert.equal(offline.code, 70);
  assert.equal((JSON.parse(offline.stdout) as { ok: boolean }).ok, false);
  assert.deepEqual(checksOf(offline.stdout), [
    ["cli", true],
    ["node", false],
  ]);
  assert.match(offline.stdout, /"next":"maia-node"/u);
});

/** A doctor run whose Node reports this Codex worker prompt check. */
const withPrompt = (
  workerPrompt?: ConnectionDetectResult["executors"][number]["workerPrompt"],
  version?: string,
) =>
  run(
    {
      detectConnections: () =>
        Effect.succeed({
          ok: true,
          value: detected(
            codex({
              binary: {
                found: true,
                onNodePath: true,
                path: "/usr/local/bin/codex",
                ...(version === undefined ? {} : { version }),
              },
              connection: {
                connectionId: "connection_01",
                name: "codex",
                state: "enabled",
              },
              ...(workerPrompt === undefined ? {} : { workerPrompt }),
            }),
          ),
        }),
      listConnections: () => Effect.succeed({ ok: true, value: CODEX_LISTED }),
      readStatus: () => Effect.succeed(NODE_STATUS),
    },
    ["doctor"],
  );

void test("doctor shows the Node's Codex worker prompt check and fails when the keys stop working", async () => {
  const ok = await withPrompt("ok", "0.160.0");
  assert.equal(ok.code, 0);
  assert.match(ok.stdout, /codex-cli\.worker-prompt: ok\n/u);

  const inconclusive = await withPrompt("inconclusive", "0.160.0");
  assert.equal(inconclusive.code, 0);
  assert.match(
    inconclusive.stdout,
    /codex-cli\.worker-prompt: ok \(probe inconclusive\)\n/u,
  );

  const failed = await withPrompt("failed", "0.161.0");
  assert.equal(failed.code, 70);
  assert.match(
    failed.stdout,
    /codex-cli\.worker-prompt: failed \(skills\.\* keys no longer honored by Codex 0\.161\.0\); next: update Maia\n/u,
  );
  const unversioned = await withPrompt("failed");
  assert.match(unversioned.stdout, /honored by this Codex\)/u);

  const older = await withPrompt();
  assert.doesNotMatch(older.stdout, /worker-prompt/u);
});

void test("doctor --node checks that Node and labels the checks of this machine", async () => {
  const bound: (string | undefined)[] = [];
  const dependencies: CliDependencyResolver = (_profile, remote) => {
    bound.push(remote?.name);
    const members: Partial<CliDependencies> = {
      detectConnections: () =>
        Effect.succeed({ ok: true, value: detected(codex({})) }),
      listConnections: () => Effect.succeed({ ok: true, value: accounts([]) }),
      readStatus: () => Effect.succeed(NODE_STATUS),
    };
    return members as CliDependencies;
  };
  const output = async (argv: readonly string[]) => {
    const stdout: string[] = [];
    await makeTestCli(dependencies)(argv, "1.0.0", {
      stderr: constVoid,
      stdout: (text) => stdout.push(text),
    });
    return stdout.join("");
  };
  const json = JSON.parse(
    await output(["--node", "edge", "--json", "doctor"]),
  ) as {
    readonly result: {
      readonly checks: readonly {
        readonly code: string;
        readonly scope: string;
      }[];
      readonly node: string;
    };
  };
  assert.deepEqual(bound, ["edge"]);
  assert.equal(json.result.node, "edge");
  assert.deepEqual(
    json.result.checks.map((check) => [check.code, check.scope]),
    [
      ["cli", "machine"],
      ["node", "node"],
      ["claude-code", "node"],
      ["codex-cli", "node"],
      ["worker", "node"],
    ],
  );
  const text = await output(["--node", "edge", "doctor"]);
  assert.match(
    text,
    /^Maia doctor failed \(Node edge\)\n {2}cli \(this machine\): ok \(1\.0\.0\)\n/u,
  );
});

/** A doctor run whose Node reports the maia its Sessions run, with ready Codex. */
const withSessionCli = (
  sessionCli?: ConnectionDetectResult["sessionCli"],
  asked: unknown[] = [],
) =>
  run(
    {
      detectConnections: (parameters) => {
        asked.push(parameters);
        return Effect.succeed({
          ok: true,
          value: {
            ...detected(
              codex({
                connection: {
                  connectionId: "connection_01",
                  name: "codex",
                  state: "enabled",
                },
              }),
            ),
            ...(sessionCli === undefined ? {} : { sessionCli }),
          },
        });
      },
      listConnections: () => Effect.succeed({ ok: true, value: CODEX_LISTED }),
      readStatus: () => Effect.succeed(NODE_STATUS),
    },
    ["doctor"],
  );

void test("doctor fails on a broken or missing maia a Session would run, in one sentence with the fix", async () => {
  const asked: unknown[] = [];
  const broken = await withSessionCli(
    { path: "/opt/old/bin/maia", state: "broken" },
    asked,
  );
  assert.deepEqual(asked, [{ sessionCli: true }]);
  assert.equal(broken.code, 70);
  assert.match(
    broken.stdout,
    /session-cli: failed \(the maia Sessions run, \/opt\/old\/bin\/maia, does not start\); next: fix or remove \/opt\/old\/bin\/maia, then restart the Node\n/u,
  );
  const missing = await withSessionCli({ state: "missing" });
  assert.equal(missing.code, 70);
  assert.match(
    missing.stdout,
    /session-cli: failed \(Sessions find no maia on the Node's PATH\); next: install the Maia CLI on the Node's PATH, then restart the Node\n/u,
  );
  const mismatched = await withSessionCli({
    nodeVersion: "0.1.0",
    path: "/opt/old/bin/maia",
    state: "mismatched",
    version: "0.0.9",
  });
  assert.equal(mismatched.code, 70);
  assert.match(
    mismatched.stdout,
    /session-cli: failed \(the maia Sessions run, \/opt\/old\/bin\/maia, is 0\.0\.9 and this Node is 0\.1\.0\); next: put this Node's maia first on its PATH or remove \/opt\/old\/bin\/maia, then restart the Node\n/u,
  );
  const unnamed = await withSessionCli({
    nodeVersion: "0.1.0",
    path: "/opt/old/bin/maia",
    state: "mismatched",
  });
  assert.match(
    unnamed.stdout,
    /session-cli: failed \(the maia Sessions run, \/opt\/old\/bin\/maia, names no version and this Node is 0\.1\.0\); next: put this Node's maia first/u,
  );
  const ok = await withSessionCli({ path: "/opt/maia/bin/maia", state: "ok" });
  assert.equal(ok.code, 0);
  assert.match(ok.stdout, /session-cli: ok \(\/opt\/maia\/bin\/maia\)\n/u);
  const older = await withSessionCli();
  assert.equal(older.code, 0);
  assert.doesNotMatch(older.stdout, /session-cli/u);
});

const SMOKE = [
  "--json",
  "doctor",
  "--smoke",
  "--project",
  "project_01",
  "--harness",
  "codex-cli",
  "--timeout",
  "5s",
];

/**
 * A Node for the smoke: the start ends at `stage`, the turn at `state`,
 * and `archived` collects the Sessions it archives.
 */
const smokeNode = ({
  archived,
  satisfied = true,
  stage = "sent",
  state = "completed",
}: {
  readonly archived: string[];
  readonly satisfied?: boolean;
  readonly stage?: "failed" | "sent";
  readonly state?: "completed" | "failed";
}): Partial<CliDependencies> => ({
  archiveSession: ({ sessionId }) => {
    archived.push(sessionId);
    return Effect.succeed({ ok: true, value: {} }) as never;
  },
  planSessions: (input) =>
    Effect.succeed({
      ok: true,
      value: {
        items: [
          {
            commands: { create: "c", send: "s", start: "t" },
            index: 0,
            line: 1,
          },
        ],
        refusals: [],
        session: input.session,
        workspaceId: "workspace_01",
      },
    }),
  readStatus: () => Effect.succeed(NODE_STATUS),
  runSessions: () =>
    Effect.succeed({
      ok: true,
      value: [
        {
          index: 0,
          receipts: {},
          sent: {},
          sessionId: "session_01",
          stage,
          ...(stage === "sent"
            ? { turnId: "turn_01" }
            : {
                error: {
                  code: "configuration_invalid",
                  message: "Host disk headroom refused.",
                  operationId: "session.start",
                  retryable: false,
                },
              }),
        },
      ],
    }) as never,
  showSession: () =>
    Effect.succeed({
      ok: true,
      value: { session: { revision: "4" } },
    }) as never,
  waitTurns: () =>
    Effect.succeed({
      ok: true,
      value: {
        method: "turn.wait",
        satisfied,
        turns: satisfied
          ? [
              {
                id: "turn_01",
                revision: "2",
                sessionId: "session_01",
                state,
                updatedAt: "2026-12-04T00:00:00.000Z",
                ...(state === "failed"
                  ? { failureReason: "runtime_failed" }
                  : {}),
              },
            ]
          : [],
      },
    }) as never,
});

void test("doctor --smoke starts a throwaway Session, waits for its reply and archives it", async () => {
  const archived: string[] = [];
  const { code, stdout } = await run(smokeNode({ archived }), SMOKE);
  assert.equal(code, 0);
  assert.deepEqual(checksOf(stdout), [
    ["cli", true],
    ["node", true],
    ["smoke.start", true],
    ["smoke.reply", true],
    ["smoke.archive", true],
  ]);
  assert.deepEqual(archived, ["session_01"]);
});

void test("doctor --smoke fails with the reason when the start is refused, the reply never comes or the turn fails", async () => {
  const refused: string[] = [];
  const start = await run(
    smokeNode({ archived: refused, stage: "failed" }),
    SMOKE,
  );
  assert.equal(start.code, 70);
  assert.match(
    start.stdout,
    /"code":"smoke\.start","detail":"Host disk headroom refused\."/u,
  );
  // The smoke archives the Session it created even though it never ran.
  assert.deepEqual(refused, ["session_01"]);

  const late = await run(smokeNode({ archived: [], satisfied: false }), SMOKE);
  assert.equal(late.code, 70);
  assert.match(late.stdout, /"detail":"no reply within 5s"/u);
  assert.match(
    late.stdout,
    /"code":"smoke\.archive","detail":"session_01","ok":true/u,
  );

  const broken = await run(smokeNode({ archived: [], state: "failed" }), SMOKE);
  assert.equal(broken.code, 70);
  assert.match(broken.stdout, /"detail":"the turn ended runtime_failed"/u);
});

void test("doctor takes the smoke's options only with --smoke, and --smoke needs a Project and an executor", async () => {
  const node = smokeNode({ archived: [] });
  const stray = await run(node, ["doctor", "--project", "project_01"]);
  // 64: the usage error, as for any other wrong argument.
  assert.equal(stray.code, 64);
  const half = await run(node, ["doctor", "--smoke", "--project", "p"]);
  assert.equal(half.code, 64);
  const badExecutor = await run(node, [
    "doctor",
    "--smoke",
    "--project",
    "p",
    "--harness",
    "Not An Id",
  ]);
  assert.equal(badExecutor.code, 64);
});

const antigravityDoctorNode = (
  item: IntegrationStatusAntigravityResult["items"][number],
  asked: unknown[] = [],
): Partial<CliDependencies> => ({
  detectConnections: () =>
    Effect.succeed({
      ok: true,
      value: detected(
        codex({
          connection: {
            connectionId: "connection_01",
            name: "codex",
            state: "enabled",
          },
        }),
      ),
    }),
  listConnections: () => Effect.succeed({ ok: true, value: CODEX_LISTED }),
  readStatus: () => Effect.succeed(NODE_STATUS),
  statusAntigravityIntegration: (input) => {
    asked.push(input);
    return Effect.succeed({
      ok: true,
      value: {
        integration: "antigravity",
        items: [item],
        method: "integration.status.antigravity",
        releaseQualified: false,
        schemaVersion: 1,
      },
    });
  },
});

void test("doctor surfaces Antigravity ACP integration status and clears sign-in cache via status read (S5)", async () => {
  const asked: unknown[] = [];
  const notAuthorized = await run(
    antigravityDoctorNode(
      {
        authorizationAvailable: false,
        nextAction: "plan_and_apply",
        reason: "no_authorization",
      },
      asked,
    ),
    ["doctor"],
  );
  assert.deepEqual(asked, [{ integration: "antigravity" }]);
  assert.equal(notAuthorized.code, 0);
  assert.match(
    notAuthorized.stdout,
    /antigravity\.integration: ok \(not authorized\)\n/u,
  );

  const authBase = {
    adapterVersion: "acp-v1",
    executableSha256: "a".repeat(64),
    ownerKinds: ["antigravity-session"] as const,
    planDigest: "b".repeat(64),
    planId: "plan_antigravity_1",
    revision: "1",
    sandboxPolicyRevision: "h4-antigravity-read-v1",
    vouchPolicyRevision: "h4-antigravity-vouch-v2:0123456789abcdef",
  };

  const active = await run(
    antigravityDoctorNode({
      activeUnsettledPermits: 0,
      authorization: { ...authBase, state: "active" },
      authorizationAvailable: true,
      nextAction: "none",
      revokingUnsettledPermits: 0,
    }),
    ["doctor"],
  );
  assert.equal(active.code, 0);
  assert.match(active.stdout, /antigravity\.integration: ok \(authorized\)\n/u);

  const fenced = await run(
    antigravityDoctorNode({
      activeUnsettledPermits: 0,
      authorization: { ...authBase, state: "cleanup_unknown" },
      authorizationAvailable: true,
      nextAction: "inspect_cleanup_unknown",
      revokingUnsettledPermits: 1,
    }),
    ["doctor"],
  );
  assert.equal(fenced.code, 70);
  assert.match(
    fenced.stdout,
    /antigravity\.integration: failed \(fenced \(cleanup_unknown\)\); next: maia integration remove antigravity\n/u,
  );
});
