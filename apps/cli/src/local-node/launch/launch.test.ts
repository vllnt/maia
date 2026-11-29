import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";

import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

import {
  launchArguments,
  serviceStartArguments,
  startLocalNode,
} from "./launch.js";

void test("launches the start form every maia-node release accepts, and asks for the service of the profile", () => {
  assert.deepEqual(launchArguments(), ["--desktop"]);
  assert.deepEqual(launchArguments("work"), ["--desktop", "--profile", "work"]);
  assert.deepEqual(serviceStartArguments("work"), [
    "service",
    "start",
    "--profile",
    "work",
    "--json",
  ]);
});

/** The answer `maia-node service start --json` gives when the profile has no service. */
const NO_SERVICE = `printf '%s\\n' '{"ok":true,"result":{"command":"service.start","installed":false,"started":false}}'`;

/**
 * Runs `body` with a `maia-node` stub first on the `PATH`. The stub records
 * each call's arguments in `calls`, answers `service start` with `service`,
 * and runs `node` for any other call.
 */
const withStub = async (
  {
    node,
    service = NO_SERVICE,
  }: { readonly node: string; readonly service?: string },
  body: (folder: string) => Promise<void>,
) => {
  const folder = await mkdtemp(join(tmpdir(), "maia-cli-launch-"));
  const path = process.env.PATH;
  const script = [
    "#!/bin/sh",
    'here="$(dirname "$0")"',
    'echo "$*" >> "$here/calls"',
    'if [ "$1" = service ]; then',
    service,
    "exit $?",
    "fi",
    node,
    "",
  ].join("\n");
  try {
    await writeFile(join(folder, "maia-node"), script);
    await chmod(join(folder, "maia-node"), 0o755);
    process.env.PATH = `${folder}${delimiter}${path ?? ""}`;
    await body(folder);
  } finally {
    process.env.PATH = path;
    await rm(folder, { force: true, recursive: true });
  }
};

const callsIn = (folder: string) =>
  readFile(join(folder, "calls"), "utf8").then((text) =>
    text.trim().split("\n"),
  );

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

const POSIX = { skip: process.platform === "win32" };

void test(
  "a launch reports the exit code of a maia-node that ends before it is ready",
  POSIX,
  () =>
    withStub({ node: "exit 75" }, async () => {
      const node = await Effect.runPromise(Effect.scoped(startLocalNode()));
      assert.equal(node.via, "process");
      const code = await Effect.runPromise(
        Effect.scoped(
          Effect.flatMap(startLocalNode(), (started) => started.exited),
        ),
      );
      assert.equal(code, 75);
    }),
);

void test(
  "a launched maia-node outlives the scope that launched it",
  POSIX,
  () =>
    withStub(
      { node: 'echo $$ > "$here/pid"\nexec sleep 30' },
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

void test(
  "an installed background service starts through its service manager, and no maia-node is spawned beside it",
  POSIX,
  () =>
    withStub(
      {
        node: 'echo spawned > "$here/spawned"',
        service: `printf '%s\\n' '{"ok":true,"result":{"command":"service.start","installed":true,"manager":"launchd","started":true}}'`,
      },
      async (folder) => {
        const node = await Effect.runPromise(
          Effect.scoped(startLocalNode("work")),
        );
        assert.equal(node.via, "service");
        assert.deepEqual(await callsIn(folder), [
          "service start --profile work --json",
        ]);
      },
    ),
);

void test(
  "a service manager that refuses fails the start with the Node's sentence, which names the command to run",
  POSIX,
  () =>
    withStub(
      {
        node: 'echo spawned > "$here/spawned"',
        service: `printf '%s\\n' '{"error":{"code":"service_failed","message":"The service manager did not start maia-node-default.service. Start it by hand: systemctl --user start '"'"'maia-node-default.service'"'"'"},"ok":false}' >&2; exit 70`,
      },
      async (folder) => {
        const failure = await Effect.runPromise(
          Effect.flip(Effect.scoped(startLocalNode())),
        );
        assert.match(
          failure.message,
          /Start it by hand: systemctl --user start 'maia-node-default\.service'/u,
        );
        assert.deepEqual(await callsIn(folder), ["service start --json"]);
      },
    ),
);

void test(
  "an unreadable answer about the service starts nothing beside it",
  POSIX,
  () =>
    withStub({ node: "exit 0", service: "echo started" }, async (folder) => {
      const failure = await Effect.runPromise(
        Effect.flip(Effect.scoped(startLocalNode())),
      );
      assert.match(failure.message, /was unreadable/u);
      assert.deepEqual(await callsIn(folder), ["service start --json"]);
    }),
);

void test(
  "a maia-node too old to report its service starts nothing beside it",
  POSIX,
  () =>
    withStub({ node: "exit 0", service: "exit 64" }, async (folder) => {
      const failure = await Effect.runPromise(
        Effect.flip(Effect.scoped(startLocalNode())),
      );
      assert.match(failure.message, /predates 'maia-node service start'/u);
      assert.deepEqual(await callsIn(folder), ["service start --json"]);
    }),
);
