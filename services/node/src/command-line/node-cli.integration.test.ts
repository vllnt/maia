import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Effect } from "effect";
import { afterAll, describe, expect, it } from "vitest";

import { uncachedNodeHome } from "../testing/built-node-environment.js";

const binary = fileURLToPath(
  new URL("../../dist/bin/maia-node.mjs", import.meta.url),
);
const uncachedHome = uncachedNodeHome();

const brokenHome = mkdtempSync(join(tmpdir(), "maia-node-broken-config-"));
writeFileSync(join(brokenHome, "config.toml"), "not toml [\n");

afterAll(() => {
  uncachedHome.remove();
  rmSync(brokenHome, { force: true, recursive: true });
});

const invoke = (
  arguments_: readonly string[],
  environment: NodeJS.ProcessEnv = uncachedHome.environment,
) =>
  Effect.sync(() =>
    spawnSync(process.execPath, [binary, ...arguments_], {
      encoding: "utf8",
      env: environment,
      maxBuffer: 64 * 1024,
      timeout: 8000,
    }),
  );

describe("built Node CLI runtime-profile surface", () => {
  it("advertises the explicit profile selector without starting Desktop", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const result = yield* invoke(["--json", "--help"]);
        expect(result.error).toBeUndefined();
        expect(result.signal).toBeNull();
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(JSON.parse(result.stdout)).toMatchObject({
          ok: true,
          result: {
            command: "help",
            usage: expect.arrayContaining([
              expect.stringContaining("--profile"),
            ]),
          },
        });
      }),
    ));

  it.each([
    ["--profile"],
    ["--profile", "../outside"],
    ["--profile", "a", "--profile", "b"],
    ["--desktop", "--profile"],
    ["--desktop", "--profile", "../outside"],
    ["--desktop", "--profile", "a", "--profile", "b"],
    ["--version", "--profile", "a"],
    ["help", "--profile", "a"],
    ["--background"],
    ["service", "show", "--profile", "../outside"],
    ["service", "install", "--profile", "a", "--yes", "--dry-run"],
  ])("rejects an invalid invocation before startup: %j", (...arguments_) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const result = yield* invoke([...arguments_, "--json"]);
        expect(result.error).toBeUndefined();
        expect(result.signal).toBeNull();
        expect(result.status).toBe(64);
        expect(result.stdout).toBe("");
        expect(JSON.parse(result.stderr)).toMatchObject({
          error: { code: "invalid_argument" },
          ok: false,
        });
      }),
    ),
  );
});

describe("built Node CLI help under a broken config.toml", () => {
  const broken = { ...process.env, ["MAIA_HOME"]: brokenHome };

  it.each([
    [["--json", "--help"]],
    [["--json", "version"]],
    [["release", "--help", "--json"]],
    [["--json", "release", "--help"]],
    [["--json", "remote", "probe", "--help"]],
  ])("prints %j without reading config.toml", (arguments_: readonly string[]) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const result = yield* invoke(arguments_, broken);
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(JSON.parse(result.stdout)).toMatchObject({ ok: true });
      }),
    ),
  );

  it("still refuses a command that reads config.toml", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const result = yield* invoke(
          ["--json", "release", "bogus", "--help"],
          broken,
        );
        expect(result.status).toBe(70);
        expect(result.stdout).toBe("");
      }),
    ));
});
