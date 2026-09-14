import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";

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

const makeDependencies = (): CliDependencies =>
  ({
    listProviderPools: () => Promise.reject(new Error("unused")),
  }) as unknown as CliDependencies;

void test("stores a Vercel AI Gateway key without Node", async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-login-"));
  const environment = process.env;
  const previous = environment.MAIA_HOME;
  environment.MAIA_HOME = root;
  const capture = createIo(() => Promise.resolve("vck_cli_test_key"));
  try {
    const exitCode = await makeCli(makeDependencies())(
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
  } finally {
    environment.MAIA_HOME = previous ?? "";
    await rm(root, { force: true, recursive: true });
  }
});

void test("rejects OAuth providers on the API-key login command", async () => {
  const capture = createIo(() => Promise.resolve("secret"));
  const exitCode = await makeCli(makeDependencies())(
    ["login", "openai-codex", "--api-key-stdin"],
    "0.0.0",
    capture.io,
  );
  assert.equal(exitCode, 64);
  assert.match(capture.stderr.join(""), /maia agent \/login/u);
});
