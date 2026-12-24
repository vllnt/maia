import assert from "node:assert/strict";
import test from "node:test";

import type { ConnectionDetectResult, ConnectionListResult } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { NODE_STATUS } from "../../testing/node-status.js";
import {
  accounts,
  codex,
  CODEX_LISTED,
  detected,
  ENABLED,
  type Executor,
  type Listed,
  listed,
  run,
} from "../testing/doctor.js";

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
