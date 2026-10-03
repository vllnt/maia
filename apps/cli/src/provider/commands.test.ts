import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import type { CliDependencies, CliIo } from "../index.js";
import { makeTestCli } from "../testing/cli.js";
import {
  absentNodeConnector,
  scriptedDependencies,
} from "../testing/scripted-node.js";

const SENTINEL_ACCESS_TOKEN = "sentinel-access-token-never-print";
const SENTINEL_REFRESH_TOKEN = "sentinel-refresh-token-never-print";

const createIo = () => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  };
  return { io, stderr, stdout };
};

/** A Node answer carrying credentials the CLI projection must drop. */
const poolsWithCredentials = {
  method: "provider.pool.list" as const,
  pools: [
    {
      accessToken: SENTINEL_ACCESS_TOKEN,
      availableCredentialCount: 2,
      credentialCount: 3,
      default: true,
      model: "openai-codex/gpt-5.5",
      poolId: "codex-primary",
      providerId: "openai-codex",
      refreshToken: SENTINEL_REFRESH_TOKEN,
    },
  ],
  releaseQualified: false as const,
  schemaVersion: "maia.provider/v1" as const,
  sourceCredential: SENTINEL_ACCESS_TOKEN,
};
const listProviderPools: CliDependencies["listProviderPools"] = () =>
  Effect.succeed({ ok: true, value: poolsWithCredentials });
const dependencies = scriptedDependencies(absentNodeConnector, {
  listProviderPools,
});

const assertNoCredentials = (capture: ReturnType<typeof createIo>): void => {
  const output = `${capture.stdout.join("")}\n${capture.stderr.join("")}`;
  assert.doesNotMatch(output, /sentinel-(?:access|refresh)-token/u);
};

void test("lists provider pool summaries as concise text without credentials", async () => {
  const capture = createIo();
  const exitCode = await makeTestCli(dependencies)(
    ["provider", "pool", "list"],
    "0.0.0",
    capture.io,
  );

  assert.equal(exitCode, 0);
  assert.deepEqual(capture.stderr, []);
  assert.equal(
    capture.stdout.join(""),
    "POOL           PROVIDER      MODEL                 CREDENTIALS  DEFAULT\ncodex-primary  openai-codex  openai-codex/gpt-5.5  2/3          default\n",
  );
  assertNoCredentials(capture);
});

void test("lists provider pool summaries as bounded JSON without credentials", async () => {
  const capture = createIo();
  const exitCode = await makeTestCli(dependencies)(
    ["provider", "pool", "list", "--json"],
    "0.0.0",
    capture.io,
  );

  assert.equal(exitCode, 0);
  assert.deepEqual(capture.stderr, []);
  assert.deepEqual(JSON.parse(capture.stdout.join("")), {
    ok: true,
    result: {
      command: "provider.pool.list",
      result: {
        pools: [
          {
            availableCredentialCount: 2,
            credentialCount: 3,
            default: true,
            model: "openai-codex/gpt-5.5",
            poolId: "codex-primary",
            providerId: "openai-codex",
          },
        ],
        releaseQualified: false,
      },
    },
  });
  assertNoCredentials(capture);
});

(
  [
    ["provider", "pool", "list", "extra"],
    ["provider", "pool", "list", "--limit", "1"],
  ] as const
).forEach((arguments_) => {
  void test(`rejects unsupported provider list input: ${arguments_.join(" ")}`, async () => {
    const capture = createIo();
    const exitCode = await makeTestCli(dependencies)(
      arguments_,
      "0.0.0",
      capture.io,
    );

    assert.equal(exitCode, 64);
    assert.deepEqual(capture.stdout, []);
    assertNoCredentials(capture);
  });
});
