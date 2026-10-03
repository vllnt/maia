import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import { prepareWorkerMcp } from "./launch.js";

it.effect(
  "resolves only a Node-installed CLI and keeps Session secrets out of its arguments",
  () =>
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      const root = yield* files.makeTempDirectoryScoped({
        prefix: "maia-mcp-launch-",
      });
      const bin = join(root, "bin");
      const worktree = join(root, "worktree");
      yield* files.makeDirectory(bin);
      yield* files.makeDirectory(worktree);
      const temporaryDirectory = join(root, "tmp");
      yield* files.makeDirectory(temporaryDirectory);
      yield* files.writeFileString(join(bin, "maia"), "#!/bin/sh\nexit 0\n", {
        mode: 0o700,
      });
      const credential = {
        ["MAIA_NODE_ORIGIN"]: "http://127.0.0.1:41999",
        ["MAIA_SESSION_CREDENTIAL"]: "c".repeat(43),
      };
      const launch = yield* prepareWorkerMcp({
        credential,
        environment: { ["PATH"]: bin },
        temporaryDirectory,
        worktree,
      });
      expect(launch).toEqual({
        args: [
          "-c",
          'cd / && exec "$@"',
          "maia-worker-mcp",
          yield* files.realPath(join(bin, "maia")),
          "mcp",
          "--worker",
        ],
        command: "/bin/sh",
      });
      expect(JSON.stringify(launch)).not.toContain(
        credential.MAIA_SESSION_CREDENTIAL,
      );
      yield* files.writeFileString(join(worktree, "node"), "worker code");
      yield* files.symlink(join(worktree, "node"), join(bin, "node"));
      const interpreterLaunch = prepareWorkerMcp({
        credential,
        environment: { ["PATH"]: bin },
        temporaryDirectory,
        worktree,
      });
      expect((yield* interpreterLaunch.pipe(Effect.flip)).code).toBe(
        "configuration_invalid",
      );
      yield* files.remove(join(worktree, "node"));
      expect((yield* interpreterLaunch.pipe(Effect.flip)).code).toBe(
        "configuration_invalid",
      );
      yield* files.remove(join(bin, "node"));
      yield* Effect.forEach(
        [
          {},
          { ["MAIA_NODE_ORIGIN"]: credential.MAIA_NODE_ORIGIN },
          { ...credential, ["MAIA_NODE_ORIGIN"]: "https://example.com" },
        ] as readonly Readonly<Record<string, string>>[],
        (bad) =>
          Effect.gen(function* () {
            expect(
              (yield* prepareWorkerMcp({
                credential: bad,
                environment: { ["PATH"]: bin },
                temporaryDirectory,
                worktree,
              }).pipe(Effect.flip)).code,
            ).toBe("configuration_invalid");
          }),
      );
      const linked = join(root, "linked-worktree");
      yield* files.symlink(worktree, linked);
      yield* Effect.forEach(
        [
          ".",
          `${join(root, "missing")}:${bin}`,
          `${join(linked, "future", "bin")}:${bin}`,
          `${bin}:.`,
          worktree,
          `${worktree}:${bin}`,
          `${temporaryDirectory}:${bin}`,
        ],
        (path) =>
          Effect.gen(function* () {
            expect(
              (yield* prepareWorkerMcp({
                credential,
                environment: { ["PATH"]: path },
                temporaryDirectory,
                worktree,
              }).pipe(Effect.flip)).code,
            ).toBe("configuration_invalid");
          }),
      );
      yield* files.writeFileString(
        join(worktree, "maia"),
        "#!/bin/sh\nexit 0\n",
      );
      expect(
        (yield* prepareWorkerMcp({
          credential,
          environment: { ["PATH"]: worktree },
          temporaryDirectory,
          worktree,
        }).pipe(Effect.flip)).code,
      ).toBe("configuration_invalid");
    }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
);
