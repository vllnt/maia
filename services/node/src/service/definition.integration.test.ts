import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { layer } from "@effect/vitest";
import { Effect, Layer } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { expect } from "vitest";

import { layoutOf, runProcess } from "../release/index.js";

import { userService } from "./definition.js";

const PROFILE = "work";
const TEMPORARY = "/var/folders/zz/zyxvpxvq6csfxvn_n0000000000000/T";

/** Prints where a Node of this process's user and environment publishes its descriptor. */
const SCRIPT = `import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
process.stdout.write(resolveCurrentLocalNodeProfileLocation({ profile: process.argv[1] }).connectionDescriptorPath);`;

/** The Node's own resolver, run in a process that has this environment and no other. */
const resolvedIn = (environment: readonly (readonly [string, string])[]) =>
  runProcess(
    "the resolver",
    ChildProcess.make(
      process.execPath,
      ["--input-type=module", "--eval", SCRIPT, PROFILE],
      {
        env: Object.fromEntries(environment),
        extendEnv: false,
        stderr: "pipe",
        stdin: "ignore",
        stdout: "pipe",
      },
    ),
    "30 seconds",
  );

const spawner = NodeChildProcessSpawner.layer.pipe(
  Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
);

layer(spawner)("the environment of the per-user service", (it) => {
  const { environment } = userService({
    layout: layoutOf("/Users/ada/.maia"),
    pins: {
      pathDirectories: ["/opt/tools/bin"],
      temporaryDirectory: TEMPORARY,
    },
    profile: PROFILE,
    userHome: "/Users/ada",
  });

  it.effect(
    "is all the Node needs to resolve the descriptor path of one started by hand",
    () =>
      Effect.gen(function* () {
        const served = yield* resolvedIn(environment);
        const byHand = yield* resolvedIn([
          ["HOME", "/Users/ada"],
          ["LANG", "en_US.UTF-8"],
          ["PATH", "/usr/local/bin:/usr/bin:/bin"],
          ["TMPDIR", `${TEMPORARY}/`],
          ["USER", "ada"],
        ]);
        expect(served.exitCode).toBe(0);
        expect(served.stdout).toBe(byHand.stdout);
        expect(served.stdout).toMatch(
          new RegExp(
            `^${TEMPORARY}/maia-\\d+/[0-9a-f]{16}/connection\\.json$`,
            "u",
          ),
        );
      }),
  );

  it.effect("is needed: without it the Node resolves another folder", () =>
    resolvedIn([]).pipe(
      Effect.map(({ exitCode, stdout }) => {
        expect(exitCode).toBe(0);
        expect(stdout).toMatch(/\/connection\.json$/u);
        expect(stdout.startsWith(TEMPORARY)).toBe(false);
      }),
    ),
  );
});
