import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";

import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

import { launchArguments, startLocalNode } from "./launch.js";

void test("launches the start form every maia-node release accepts, with the profile when one is named", () => {
  assert.deepEqual(launchArguments(), ["--desktop"]);
  assert.deepEqual(launchArguments("work"), ["--desktop", "--profile", "work"]);
});

/** Runs `body` with a `maia-node` stub, made of `script`, first on the `PATH`. */
const withStub = async (
  script: string,
  body: (folder: string) => Promise<void>,
) => {
  const folder = await mkdtemp(join(tmpdir(), "maia-cli-launch-"));
  const path = process.env.PATH;
  try {
    await writeFile(join(folder, "maia-node"), `#!/bin/sh\n${script}\n`);
    await chmod(join(folder, "maia-node"), 0o755);
    process.env.PATH = `${folder}${delimiter}${path ?? ""}`;
    await body(folder);
  } finally {
    process.env.PATH = path;
    await rm(folder, { force: true, recursive: true });
  }
};

const pidIn = (file: string) =>
  Effect.runPromise(
    Effect.tryPromise(() => readFile(file, "utf8")).pipe(
      Effect.map(Number),
      Effect.filterOrFail((pid) => Number.isInteger(pid) && pid > 0),
      Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 100 }),
    ),
  );

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

void test(
  "a launch reports the exit code of a maia-node that ends before it is ready",
  { skip: process.platform === "win32" },
  () =>
    withStub("exit 75", async () => {
      const code = await Effect.runPromise(
        Effect.scoped(Effect.flatMap(startLocalNode(), (node) => node.exited)),
      );
      assert.equal(code, 75);
    }),
);

void test(
  "a launched maia-node outlives the scope that launched it",
  { skip: process.platform === "win32" },
  () =>
    withStub(
      'echo $$ > "$(dirname "$0")/pid"\nexec sleep 30',
      async (folder) => {
        await Effect.runPromise(Effect.scoped(startLocalNode()));
        const pid = await pidIn(join(folder, "pid"));
        try {
          assert.equal(isAlive(pid), true);
        } finally {
          process.kill(pid, "SIGKILL");
        }
      },
    ),
);
