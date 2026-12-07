import { homedir } from "node:os";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import type { ProtocolError } from "@maiaos/sdk";
import {
  Config,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";

const MAX_CONFIG_BYTES = 32_768;

const argument = Schema.String.check(
  Schema.isPattern(/^[^\0]*$/u),
  Schema.makeFilter((value) => new TextEncoder().encode(value).length <= 1024),
);
const currentUser = (info: FileSystem.File.Info) =>
  typeof process.geteuid === "function" &&
  Option.getOrUndefined(info.uid) === process.geteuid();
const trustedExecutable = (info: FileSystem.File.Info) =>
  info.type === "File" &&
  (info.mode & 0o111) !== 0 &&
  (info.mode & 0o022) === 0 &&
  (currentUser(info) || Option.getOrUndefined(info.uid) === 0);

const decodeEditor = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.TupleWithRest(
      Schema.Tuple([argument.check(Schema.isPattern(/^\//u))]),
      [argument],
    ).check(Schema.isMaxLength(32)),
  ),
);

const invalidConfig: ProtocolError = {
  code: "configuration_invalid",
  message:
    "Set editors/<profile>.json in Maia home to an array starting with the editor's absolute executable path.",
  retryable: false,
};

const editorDirectory = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const configuredHome = yield* Config.option(Config.String("MAIA_HOME"));
  const home = Option.getOrUndefined(configuredHome);
  if (home !== undefined && !path.isAbsolute(home))
    return yield* Effect.fail(invalidConfig);
  const directory = path.join(home ?? path.join(homedir(), ".maia"), "editors");
  const folder = yield* fs.lstat(directory);
  if (
    folder.type !== "Directory" ||
    !currentUser(folder) ||
    (folder.mode & 0o022) !== 0
  )
    return yield* Effect.fail(invalidConfig);
  return directory;
});

const readEditor = Effect.fn("Cli.readEditor")(function* (profile: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* editorDirectory;
  const file = path.join(directory, `${profile}.json`);
  const info = yield* fs.lstat(file);
  if (
    info.type !== "File" ||
    !currentUser(info) ||
    (info.mode & 0o022) !== 0 ||
    info.size > MAX_CONFIG_BYTES
  )
    return yield* Effect.fail(invalidConfig);
  const handle = yield* fs.open(file);
  const bytes = yield* handle.readAlloc(MAX_CONFIG_BYTES + 1);
  if (Option.isNone(bytes) || bytes.value.length > MAX_CONFIG_BYTES)
    return yield* Effect.fail(invalidConfig);
  const text = yield* Effect.try(() =>
    new TextDecoder("utf-8", { fatal: true }).decode(bytes.value),
  );
  const argv = yield* decodeEditor(text);
  if (!trustedExecutable(yield* fs.stat(argv[0])))
    return yield* Effect.fail(invalidConfig);
  return argv;
});

const launchFailed: ProtocolError = {
  code: "configuration_invalid",
  message: "The configured editor could not open the worktree.",
  retryable: false,
};

const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
const editorPlatform = Layer.merge(
  NodeChildProcessSpawner.layer.pipe(Layer.provide(platform)),
  platform,
);

const launchEditor = Effect.fn("Cli.launchEditor")(function* (
  editor: string,
  arguments_: readonly string[],
  json: boolean,
) {
  const stdio = json ? "ignore" : "inherit";
  const child = yield* ChildProcess.make(editor, arguments_, {
    detached: false,
    shell: false,
    stderr: stdio,
    stdin: stdio,
    stdout: stdio,
  });
  if (Number(yield* child.exitCode) !== 0)
    return yield* Effect.fail(launchFailed);
});

/** Run the configured executable with the checked worktree path as one argument. */
export const openWorktreeEditor = (
  path: string,
  profile: string,
  json: boolean,
) =>
  Effect.gen(function* () {
    const [editor, ...arguments_] = yield* readEditor(profile).pipe(
      Effect.scoped,
      Effect.mapError(() => invalidConfig),
    );
    yield* launchEditor(editor, [...arguments_, path], json).pipe(
      Effect.scoped,
      Effect.mapError(() => launchFailed),
    );
  }).pipe(Effect.provide(editorPlatform));
