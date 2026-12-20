import { dirname } from "node:path";

import { Effect, FileSystem } from "effect";

import { ProfilePaths } from "../../../runtime/index.js";
import {
  visitDatabase,
  writeDatabase,
} from "../../../testing/database-files.js";
import { type NodeCliIo, runNodeCli } from "../../index.js";

/** The state check of a `maia-node` command line, on profiles a test prepares under a root. */
export const VERSION = "0.4.0-canary.7";
export const olderSchema = 12;

export const databasePathOf = (root: string, profile = "default") =>
  ProfilePaths.use((paths) =>
    paths.locateDatabase({ profile, runtimeRootOverride: root }),
  ).pipe(Effect.provide(ProfilePaths.layer));

export const prepareProfile = (
  root: string,
  prepare: Parameters<typeof writeDatabase>[1],
  profile = "default",
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* databasePathOf(root, profile);
    yield* fileSystem.makeDirectory(dirname(path), {
      mode: 0o700,
      recursive: true,
    });
    yield* writeDatabase(path, prepare);
    yield* visitDatabase(path);
    return path;
  });

export const run = (root: string, arguments_: readonly string[]) =>
  Effect.gen(function* () {
    const stderr: string[] = [];
    const stdout: string[] = [];
    const io: NodeCliIo = {
      stderr: (text) => {
        stderr.push(text);
      },
      stdout: (text) => {
        stdout.push(text);
      },
    };
    const exitCode = yield* runNodeCli(arguments_, {
      io,
      runtimeRootOverride: root,
      version: VERSION,
    });
    return { exitCode, stderr: stderr.join(""), stdout: stdout.join("") };
  });
