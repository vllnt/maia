import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { it } from "@effect/vitest";
import { Deferred, Effect, FileSystem, Layer, Stream } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { expect } from "vitest";

import { builtNodeHeadroomEnvironment } from "../testing/built-node-environment.js";

import { SHIPPED_MAIA } from "./shipped-definitions.js";

const nodeBin = fileURLToPath(
  new URL("../../dist/bin/maia-node.mjs", import.meta.url),
);
const cliBin = fileURLToPath(
  new URL("../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const platform = Layer.mergeAll(
  NodeFileSystem.layer,
  NodePath.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);

it.effect(
  "built ordinary Node binds shipped Maia through actual CLI and replays after restart",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        prefix: "maia-shipped-",
      });
      const environment = Object.fromEntries([
        ["HOME", root],
        ["MAIA_CLI_TEST_MODE", "1"],
        ["MAIA_CLI_TEST_RUNTIME_ROOT", root],
        ...Object.entries(builtNodeHeadroomEnvironment),
        ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE", "1"],
        ["MAIA_NODE_TEST_MODE", "1"],
        ["MAIA_NODE_TEST_RUNTIME_ROOT", root],
        ["PATH", `${dirname(process.execPath)}:/usr/bin:/bin`],
        ["TMPDIR", root],
        ["USERPROFILE", root],
      ]);
      const command = (binary: string, commandArguments: readonly string[]) =>
        Effect.gen(function* () {
          const handle = yield* ChildProcess.make(binary, commandArguments, {
            cwd: root,
            env: environment,
            extendEnv: false,
            stderr: "pipe",
            stdin: "ignore",
            stdout: "pipe",
          });
          const [stdout, stderr, code] = yield* Effect.all(
            [
              handle.stdout.pipe(
                Stream.decodeText,
                Stream.runFold(
                  () => "",
                  (a, b) => a + b,
                ),
              ),
              handle.stderr.pipe(
                Stream.decodeText,
                Stream.runFold(
                  () => "",
                  (a, b) => a + b,
                ),
              ),
              handle.exitCode,
            ],
            { concurrency: "unbounded" },
          );
          expect(code, stderr).toBe(0);
          expect(stdout.length).toBeLessThan(65_536);
          return stdout;
        }).pipe(Effect.scoped, Effect.timeout("10 seconds"));
      const cli = (commandArguments: readonly string[]) =>
        command(process.execPath, [cliBin, ...commandArguments, "--json"]).pipe(
          Effect.map(
            (text) =>
              (
                JSON.parse(text) as {
                  result: { result: Record<string, unknown> };
                }
              ).result,
          ),
        );
      const start = () =>
        Effect.gen(function* () {
          const ready = yield* Deferred.make<true>();
          const handle = yield* ChildProcess.make(
            process.execPath,
            [nodeBin, "--desktop", "--json"],
            {
              cwd: root,
              env: environment,
              extendEnv: false,
              forceKillAfter: "2 seconds",
              killSignal: "SIGTERM",
              stderr: "pipe",
              stdin: "ignore",
              stdout: "pipe",
            },
          );
          yield* handle.stdout.pipe(
            Stream.decodeText,
            Stream.splitLines,
            Stream.runForEach((line) =>
              line.includes('"maia.node-api.ready"')
                ? Deferred.succeed(ready, true)
                : Effect.void,
            ),
            Effect.forkScoped,
          );
          yield* handle.stderr.pipe(Stream.runDrain, Effect.forkScoped);
          yield* Deferred.await(ready).pipe(Effect.timeout("8 seconds"));
          return handle;
        });
      const stop = (handle: Effect.Success<ReturnType<typeof start>>) =>
        Effect.gen(function* () {
          yield* handle.kill({
            forceKillAfter: "2 seconds",
            killSignal: "SIGTERM",
          });
          yield* handle.exitCode.pipe(Effect.timeout("10 seconds"));
        });
      yield* fs.makeDirectory(`${root}/repo`);
      yield* command("/usr/bin/git", ["-C", `${root}/repo`, "init", "--quiet"]);
      yield* command("/usr/bin/git", [
        "-C",
        `${root}/repo`,
        "-c",
        "user.name=Maia Test",
        "-c",
        "user.email=maia@example.invalid",
        "commit",
        "--allow-empty",
        "-m",
        "fixture",
      ]);
      const first = yield* start();
      const registered = yield* cli([
        "project",
        "register",
        `${root}/repo`,
        "--command-id",
        "command_shipped_project",
      ]);
      const workspaceId = registered.result.workspaceId;
      expect(typeof workspaceId).toBe("string");
      const arguments_ = [
        "session",
        "create",
        "--workspace",
        String(workspaceId),
        "--command-id",
        "command_shipped_maia",
        "--agent-definition",
        "maia",
        "--agent-definition-version",
        "1",
        "--agent-definition-digest",
        SHIPPED_MAIA.reference.contentDigest,
      ];
      const created = yield* cli(arguments_);
      const sessionId = String(created.result.sessionId);
      const shown = yield* cli(["session", "show", sessionId]);
      expect(shown.result.session).toMatchObject({
        agentDefinitionRef: SHIPPED_MAIA.reference,
        state: "idle",
      });
      yield* stop(first);
      const second = yield* start();
      const replay = yield* cli(arguments_);
      expect(replay.result).toMatchObject({ delivery: "duplicate", sessionId });
      const reopened = yield* cli(["session", "show", sessionId]);
      expect(reopened.result.session).toMatchObject({
        agentDefinitionRef: SHIPPED_MAIA.reference,
        state: "idle",
      });
      yield* stop(second);
    }).pipe(Effect.scoped, Effect.provide(platform)),
  { timeout: 60_000 },
);
