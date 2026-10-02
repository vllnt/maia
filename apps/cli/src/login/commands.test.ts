import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { resolveMaiaAuthPath } from "@maiaos/agent";
import * as Effect from "effect/Effect";

import type { CliIo } from "../index.js";
import { makeTestCli } from "../testing/cli.js";
import {
  absentNodeConnector,
  scriptedDependencies,
} from "../testing/scripted-node.js";

const createIo = (stdin?: CliIo["stdin"]) => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const io: CliIo = {
    stderr(text) {
      stderr.push(text);
    },
    ...(stdin === undefined ? {} : { stdin }),
    stdout(text) {
      stdout.push(text);
    },
  };
  return { io, stderr, stdout };
};

/** The production dependencies over no Node: a Node operation fails the test command. */
const makeDependencies = () => scriptedDependencies(absentNodeConnector);

/** Runs with `MAIA_HOME` in a temporary directory and restores the previous value. */
const withMaiaHome = async (run: (root: string) => Promise<void>) => {
  const root = await mkdtemp(join(tmpdir(), "maia-login-"));
  const environment = process.env;
  const previous = environment.MAIA_HOME;
  environment.MAIA_HOME = root;
  try {
    assert.equal(resolveMaiaAuthPath(environment), join(root, "auth.json"));
    await run(root);
  } finally {
    if (previous === undefined) delete environment.MAIA_HOME;
    else environment.MAIA_HOME = previous;
    await rm(root, { force: true, recursive: true });
  }
};

void test("stores a Vercel AI Gateway key through Pi without Node", async () => {
  await withMaiaHome(async (root) => {
    const capture = createIo(() => Effect.succeed("vck_cli_test_key\n"));
    const exitCode = await makeTestCli(makeDependencies())(
      ["--json", "login", "vercel-ai-gateway", "--api-key-stdin"],
      "0.0.0",
      capture.io,
    );
    const stored = JSON.parse(
      await readFile(join(root, "auth.json"), "utf8"),
    ) as {
      readonly ["vercel-ai-gateway"]: { readonly key: string };
    };
    assert.equal(exitCode, 0);
    assert.equal(stored["vercel-ai-gateway"]?.key, "vck_cli_test_key");
    assert.match(capture.stdout.join(""), /vercel-ai-gateway/u);
    assert.equal(capture.stdout.join("").includes("vck_"), false);
  });
});

void test("refuses an API key for a subscription-only provider and unknown targets", async () => {
  await withMaiaHome(async (root) => {
    const capture = createIo(() => Effect.succeed("secret"));
    const exitCode = await makeTestCli(makeDependencies())(
      ["login", "openai-codex", "--api-key-stdin"],
      "0.0.0",
      capture.io,
    );
    assert.equal(exitCode, 64);
    assert.match(
      capture.stderr.join(""),
      /signs in with a subscription: run 'maia login openai-codex' at a terminal/u,
    );
    const unknown = createIo(() => Effect.succeed("secret"));
    assert.equal(
      await makeTestCli(makeDependencies())(
        ["login", "gemini", "--api-key-stdin"],
        "0.0.0",
        unknown.io,
      ),
      64,
    );
    assert.match(unknown.stderr.join(""), /Unknown login target 'gemini'/u);
    const stored = await readFile(join(root, "auth.json"), "utf8").catch(
      () => "{}",
    );
    assert.deepEqual(Object.keys(JSON.parse(stored) as object), []);
  });
});
