import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { Effect } from "effect";

const officialPiEntry = import.meta.resolve("@earendil-works/pi-coding-agent");
const runnerEntry = new URL("../runner/runner.js", import.meta.url).href;
const runtimeEntry = new URL("runtime.js", import.meta.url).href;

const withTemporaryDirectory = <TValue, TError, TRequirements>(
  use: (directory: string) => Effect.Effect<TValue, TError, TRequirements>,
) =>
  Effect.acquireUseRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "maia-agent-network-policy-"))),
    use,
    (directory) =>
      Effect.promise(() => rm(directory, { force: true, recursive: true })),
  );

const fixtureScript = `
import { existsSync } from "node:fs";
import {
  DefaultPackageManager,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from ${JSON.stringify(officialPiEntry)};

const root = process.env.TEST_ROOT;
const marker = process.env.TEST_REGISTRY_MARKER;
if (root === undefined || marker === undefined) throw new Error("fixture paths missing");
const fetchAttempts = [];
globalThis.fetch = async (input) => {
  fetchAttempts.push(String(input));
  throw new Error("unexpected network request");
};

let startupCode = 0;
if (process.env.TEST_AGENT_PATH === "runner") {
  const { runMaiaAgent } = await import(${JSON.stringify(runnerEntry)});
  startupCode = await runMaiaAgent(["--version"], {
    env: { MAIA_AGENT_HOME: root, MAIA_HOME: root },
    io: { stderr: () => {}, stdout: () => {} },
  });
} else if (process.env.TEST_AGENT_PATH === "session") {
  const { createMaiaAgentSession } = await import(${JSON.stringify(runtimeEntry)});
  const result = await createMaiaAgentSession({
    agentDirectory: root,
    cwd: root,
    model: "openai-codex/gpt-5.5",
    sessionManager: SessionManager.inMemory(root),
  });
  try {
    if (result.session.model?.provider !== "openai-codex" || result.session.model.id !== "gpt-5.5") {
      throw new Error("explicit model unavailable");
    }
  } finally {
    result.session.dispose();
  }
}

const { getLatestPiRelease } = await import(
  new URL("./utils/version-check.js", ${JSON.stringify(officialPiEntry)}),
);
const release = await getLatestPiRelease("0.85.1", { timeoutMs: 50 }).catch(() => undefined);
const settingsManager = SettingsManager.inMemory({
  npmCommand: [process.execPath, process.env.TEST_FAKE_NPM],
  packages: ["npm:maia-hidden-egress-fixture"],
});
const packageManager = new DefaultPackageManager({
  agentDir: root,
  cwd: root,
  settingsManager,
});
const updates = await packageManager.checkForAvailableUpdates();
const runtime = await ModelRuntime.create({
  allowModelNetwork: false,
  modelsPath: null,
  refreshOnCreate: false,
});
const modelAvailable = runtime.getModel("openai-codex", "gpt-5.5") !== undefined;
console.log(JSON.stringify({
  fetchAttempts,
  modelAvailable,
  offline: process.env.PI_OFFLINE,
  registryAttempted: existsSync(marker),
  release: release?.version ?? "none",
  skipVersionCheck: process.env.PI_SKIP_VERSION_CHECK,
  startupCode,
  updates: updates.length,
}));
`;

type FixtureResult = {
  readonly fetchAttempts: readonly string[];
  readonly modelAvailable: boolean;
  readonly offline: string;
  readonly registryAttempted: boolean;
  readonly release: unknown;
  readonly skipVersionCheck: string;
  readonly startupCode: number;
  readonly updates: number;
};

const runFixture = (
  root: string,
  agentPath: "control" | "runner" | "session",
  inheritedFlags: boolean,
): Effect.Effect<FixtureResult> =>
  Effect.gen(function* () {
    const marker = join(root, `registry-${agentPath}`);
    const fakeNpm = join(root, `fake-npm-${agentPath}.mjs`);
    yield* Effect.promise(() =>
      writeFile(
        fakeNpm,
        `#!/usr/bin/env node\nimport { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "called");\nprocess.stdout.write("999.0.0\\n");\n`,
        { mode: 0o700 },
      ),
    );
    const environment: NodeJS.ProcessEnv = {
      ["HOME"]: root,
      ["LANG"]: "C",
      ["LC_ALL"]: "C",
      ["MAIA_AGENT_HOME"]: root,
      ["MAIA_HOME"]: root,
      ["PATH"]: "",
      ["TEST_AGENT_PATH"]: agentPath,
      ["TEST_FAKE_NPM"]: fakeNpm,
      ["TEST_REGISTRY_MARKER"]: marker,
      ["TEST_ROOT"]: root,
      ["TMPDIR"]: root,
      ["USERPROFILE"]: root,
      ...(inheritedFlags
        ? { ["PI_OFFLINE"]: "0", ["PI_SKIP_VERSION_CHECK"]: "false" }
        : {}),
    };
    const child = yield* Effect.sync(() =>
      spawnSync(
        process.execPath,
        ["--input-type=module", "--eval", fixtureScript],
        {
          cwd: root,
          encoding: "utf8",
          env: environment,
          maxBuffer: 1024 * 1024,
          timeout: 10_000,
        },
      ),
    );
    assert.equal(child.error, undefined);
    assert.equal(child.signal ?? "none", "none");
    assert.equal(child.status, 0, child.stderr);
    assert.equal(existsSync(marker), agentPath === "control");
    return JSON.parse(child.stdout.trim()) as FixtureResult;
  });

void test("detects upstream update traffic without the Maia policy", async () => {
  await Effect.runPromise(
    withTemporaryDirectory((root) =>
      runFixture(root, "control", false).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            assert.deepEqual(result.fetchAttempts, [
              "https://pi.dev/api/latest-version",
            ]);
            assert.equal(result.registryAttempted, true);
          }),
        ),
      ),
    ),
  );
});

void test("suppresses official Pi startup update traffic while retaining model selection", async () => {
  await Effect.runPromise(
    withTemporaryDirectory((root) =>
      Effect.forEach(
        [
          { agentPath: "session" as const, inheritedFlags: false },
          { agentPath: "session" as const, inheritedFlags: true },
          { agentPath: "runner" as const, inheritedFlags: false },
          { agentPath: "runner" as const, inheritedFlags: true },
        ],
        ({ agentPath, inheritedFlags }) =>
          runFixture(root, agentPath, inheritedFlags).pipe(
            Effect.tap((result) =>
              Effect.sync(() => {
                assert.deepEqual(result, {
                  fetchAttempts: [],
                  modelAvailable: true,
                  offline: "1",
                  registryAttempted: false,
                  release: "none",
                  skipVersionCheck: "1",
                  startupCode: 0,
                  updates: 0,
                });
              }),
            ),
          ),
        { discard: true },
      ),
    ),
  );
});
