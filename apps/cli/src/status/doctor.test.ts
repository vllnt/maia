import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type {
  ConnectionDetectResult,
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

import {
  accounts,
  checksOf,
  codex,
  CODEX_LISTED,
  detected,
  ENABLED,
  run,
} from "./testing/doctor.js";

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
