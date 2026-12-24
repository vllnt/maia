import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

import { launchArguments, startLocalNode } from "./launch.js";
import { serviceStartArguments } from "./service/index.js";
import {
  callsIn,
  CLI_VERSION,
  noService,
  POSIX,
  withStub,
} from "./testing/launch.js";

void test("launches the start form with the file its error goes to, and asks for the service of the profile", () => {
  assert.deepEqual(launchArguments("/tmp/x/error.json"), [
    "--desktop",
    "--error-file",
    "/tmp/x/error.json",
  ]);
  assert.deepEqual(launchArguments("/tmp/x/error.json", "work"), [
    "--desktop",
    "--profile",
    "work",
    "--error-file",
    "/tmp/x/error.json",
  ]);
  assert.deepEqual(serviceStartArguments("work"), [
    "service",
    "start",
    "--profile",
    "work",
    "--json",
  ]);
});

/** A start that writes `line` to the file its `--error-file` names, then exits with `code`. */
const failsWith = (line: string, code: number) =>
  [
    'while [ "$#" -gt 0 ]; do',
    '  if [ "$1" = --error-file ]; then file="$2"; fi',
    "  shift",
    "done",
    `printf '%s\\n' '${line}' > "$file"`,
    'echo "$file" > "$here/error-file"',
    `exit ${String(code)}`,
  ].join("\n");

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
  POSIX,
  () =>
    withStub({ node: "exit 75" }, async () => {
      // Each launched stub outlives its call: wait for its end before the
      // next launch and before `withStub` removes the folder.
      const node = await Effect.runPromise(
        Effect.scoped(
          Effect.tap(
            startLocalNode(undefined, CLI_VERSION),
            (started) => started.exited,
          ),
        ),
      );
      assert.equal(node.via, "process");
      const exit = await Effect.runPromise(
        Effect.scoped(
          Effect.flatMap(
            startLocalNode(undefined, CLI_VERSION),
            (started) => started.exited,
          ),
        ),
      );
      assert.deepEqual(exit, { code: 75 });
    }),
);

/** The `--json` error line `maia-node` writes when its worker package is group-writable. */
const WRITABLE_PACKAGE = {
  code: "path_invalid",
  message:
    "The managed Pi worker package is writable by group or others. Remove that access, then start the Node again.",
  retryable: false,
};

void test(
  "a launch reads the error a maia-node that ends before it is ready wrote, runs no --version, and removes the error file's folder",
  POSIX,
  () =>
    withStub(
      {
        node: failsWith(
          JSON.stringify({ error: WRITABLE_PACKAGE, ok: false }),
          70,
        ),
      },
      async (folder) => {
        const exit = await Effect.runPromise(
          Effect.scoped(
            Effect.flatMap(
              startLocalNode("work", CLI_VERSION),
              (started) => started.exited,
            ),
          ),
        );
        assert.deepEqual(exit, { code: 70, error: WRITABLE_PACKAGE });
        const written = await readFile(join(folder, "error-file"), "utf8");
        const errorFile = written.trim();
        assert.deepEqual(await callsIn(folder), [
          "service start --profile work --json",
          `--desktop --profile work --error-file ${errorFile}`,
        ]);
        await assert.rejects(stat(dirname(errorFile)), { code: "ENOENT" });
      },
    ),
);

void test(
  "a launch reports no error when the error file holds no protocol error",
  POSIX,
  () =>
    withStub({ node: failsWith("not json", 70) }, async () => {
      const exit = await Effect.runPromise(
        Effect.scoped(
          Effect.flatMap(
            startLocalNode(undefined, CLI_VERSION),
            (started) => started.exited,
          ),
        ),
      );
      assert.deepEqual(exit, { code: 70 });
    }),
);

void test(
  "a launch reports no error when the maia-node that ended wrote no error file",
  POSIX,
  () =>
    withStub({ node: "exit 70" }, async () => {
      const exit = await Effect.runPromise(
        Effect.scoped(
          Effect.flatMap(
            startLocalNode(undefined, CLI_VERSION),
            (started) => started.exited,
          ),
        ),
      );
      assert.deepEqual(exit, { code: 70 });
    }),
);

/** The error `maia-node` writes for a failure whose message it cut to the protocol's 1024 characters. */
const CUT_TO_LIMIT = {
  code: "path_invalid",
  message: `The local runtime directory could not be prepared: ${"x".repeat(970)}...`,
  retryable: false,
};

void test(
  "a launch reads an error whose message maia-node cut to the protocol's limit",
  POSIX,
  () =>
    withStub(
      {
        node: failsWith(JSON.stringify({ error: CUT_TO_LIMIT, ok: false }), 70),
      },
      async () => {
        assert.equal(CUT_TO_LIMIT.message.length, 1024);
        const exit = await Effect.runPromise(
          Effect.scoped(
            Effect.flatMap(
              startLocalNode(undefined, CLI_VERSION),
              (started) => started.exited,
            ),
          ),
        );
        assert.deepEqual(exit, { code: 70, error: CUT_TO_LIMIT });
      },
    ),
);

void test(
  "a launched maia-node outlives the scope that launched it",
  POSIX,
  () =>
    withStub(
      { node: 'echo $$ > "$here/pid"\nexec sleep 30' },
      async (folder) => {
        await Effect.runPromise(
          Effect.scoped(startLocalNode(undefined, CLI_VERSION)),
        );
        const pid = await pidIn(join(folder, "pid"));
        try {
          assert.equal(isAlive(pid), true);
        } finally {
          process.kill(pid, "SIGKILL");
        }
      },
    ),
);

const CLI_BIN_PATH = fileURLToPath(
  new URL("../../../dist/bin/maia.mjs", import.meta.url),
);
const CLI_PACKAGE = new URL("../../../package.json", import.meta.url);
/** The exit code of a command a signal interrupted, as a shell reports it. */
const EXIT_INTERRUPTED = 130;

void test(
  "Ctrl-C while maia node start waits for the Node removes the private folder of its error file and exits 130",
  POSIX,
  async () => {
    const version: unknown = Reflect.get(
      new Object(JSON.parse(await readFile(CLI_PACKAGE, "utf8"))),
      "version",
    );
    assert.equal(typeof version, "string");
    const node = [
      'while [ "$#" -gt 0 ]; do',
      '  if [ "$1" = --error-file ]; then file="$2"; fi',
      "  shift",
      "done",
      'echo "$$" > "$here/pid"',
      'echo "$file" > "$here/error-file"',
      "exec sleep 60",
    ].join("\n");
    await withStub(
      { node, service: noService(String(version)) },
      async (folder) => {
        const profile = join(folder, "profile");
        const temporary = join(profile, "tmp");
        await mkdir(temporary, { recursive: true });
        const command = spawn(
          process.execPath,
          [CLI_BIN_PATH, "node", "start"],
          {
            env: {
              ...process.env,
              ["HOME"]: profile,
              ["MAIA_HOME"]: join(profile, "maia"),
              ["TMPDIR"]: temporary,
              ["XDG_RUNTIME_DIR"]: join(profile, "runtime"),
              ["XDG_STATE_HOME"]: join(profile, "state"),
            },
            stdio: "ignore",
          },
        );
        const exited = once(command, "exit");
        const pid = await pidIn(join(folder, "pid"));
        try {
          const written = await readFile(join(folder, "error-file"), "utf8");
          const errorFile = written.trim();
          await stat(dirname(errorFile));
          command.kill("SIGINT");
          await exited;
          await assert.rejects(stat(dirname(errorFile)), { code: "ENOENT" });
          assert.equal(command.exitCode, EXIT_INTERRUPTED);
        } finally {
          command.kill("SIGKILL");
          if (isAlive(pid)) process.kill(pid, "SIGKILL");
        }
      },
    );
  },
);
