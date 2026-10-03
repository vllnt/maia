import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const DEVELOPMENT_CLI_PATH = fileURLToPath(new URL("cli.js", import.meta.url));
const PACKAGE_VERSION = (
  JSON.parse(
    readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
  ) as { readonly version: string }
).version;
const PROCESS_MAX_BUFFER_BYTES = 65_536;
const PROCESS_TIMEOUT_MS = 10_000;

const runDevelopmentCliProcess = (arguments_: readonly string[]) =>
  spawnSync(process.execPath, [DEVELOPMENT_CLI_PATH, ...arguments_], {
    encoding: "utf8",
    env: { ["PATH"]: process.env.PATH ?? "" },
    maxBuffer: PROCESS_MAX_BUFFER_BYTES,
    timeout: PROCESS_TIMEOUT_MS,
  });

void test("runs the product CLI with the package manifest version when executed directly", () => {
  const result = runDevelopmentCliProcess(["--json", "version"]);

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), {
    ok: true,
    result: {
      command: "version",
      name: "maia",
      protocol: "maia.protocol/v1alpha1",
      version: PACKAGE_VERSION,
    },
  });
});

void test("reports usage failures through the bootstrap exit code", () => {
  const result = runDevelopmentCliProcess(["--json", "--unknown-option"]);

  assert.equal(result.error, undefined);
  assert.equal(result.status, 64);
  assert.equal(result.stdout, "");
  assert.equal(JSON.parse(result.stderr).ok, false);
});

void test("does not run when imported as a module", async () => {
  const previousExitCode = process.exitCode;
  const module = await import("./cli.js");

  assert.equal(typeof module.runDevelopmentCli, "function");
  assert.equal(process.exitCode, previousExitCode);
});
