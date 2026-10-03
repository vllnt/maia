import { delimiter, isAbsolute, join, relative } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  SESSION_CREDENTIAL_VARIABLE,
  SESSION_NODE_ORIGIN_VARIABLE,
  workerToolDefinitions,
} from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";

/** Reserved to Maia's launch configuration, never a user MCP server. */
export const WORKER_MCP_SERVER = "maia_worker";
export const WORKER_MCP_TOOLS = workerToolDefinitions().map(({ name }) => name);
export const WORKER_MCP_ENVIRONMENT = [
  SESSION_CREDENTIAL_VARIABLE,
  SESSION_NODE_ORIGIN_VARIABLE,
] as const;

export type WorkerMcpLaunch = {
  readonly args: readonly string[];
  readonly command: string;
};
const unavailable = () =>
  makeNodeRuntimeError(
    "configuration_invalid",
    "Worker MCP needs its Session credential and an installed maia on the Node's absolute PATH.",
  );

const outside = (root: string, path: string): boolean => {
  const part = relative(root, path);
  return part.startsWith("../") || isAbsolute(part);
};

type LaunchInput = {
  readonly credential: Readonly<Record<string, string>>;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly temporaryDirectory: string;
  readonly worktree: string;
};

const launchDirectories = (input: LaunchInput) =>
  Effect.gen(function* () {
    if (
      !/^[A-Za-z0-9_-]{43}$/u.test(
        input.credential[SESSION_CREDENTIAL_VARIABLE] ?? "",
      ) ||
      !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/u.test(
        input.credential[SESSION_NODE_ORIGIN_VARIABLE] ?? "",
      )
    )
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "Worker MCP needs its Session credential and loopback origin.",
        ),
      );
    const directories = (input.environment.PATH ?? "").split(delimiter);
    if (
      directories.length > 128 ||
      directories.some((path) => !isAbsolute(path))
    )
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "Worker MCP needs an absolute Node PATH.",
        ),
      );
    return directories;
  });

/** The published CLI's env-node shebang must not select a worker-controlled symlink. */
const trustedInterpreter = Effect.fn("WorkerMcp.trustedInterpreter")(function* (
  directory: string,
  roots: readonly string[],
) {
  const files = yield* FileSystem.FileSystem;
  const entries = yield* files.readDirectory(directory);
  if (!entries.includes("node")) return;
  // Directory entries include dangling symlinks; their unresolved targets fail closed.
  const target = yield* files.realPath(join(directory, "node"));
  if (roots.some((root) => !outside(root, target)))
    return yield* Effect.fail(unavailable());
});

/** Reject worker-writable PATH entries even when they do not yet contain maia or node. */
const trustedDirectories = Effect.fn("WorkerMcp.trustedDirectories")(function* (
  input: LaunchInput,
) {
  const files = yield* FileSystem.FileSystem;
  const directories = yield* launchDirectories(input);
  const roots = yield* Effect.forEach(
    [input.worktree, input.temporaryDirectory],
    (path) => files.realPath(path),
  );
  yield* Effect.forEach(directories, (directory) =>
    Effect.gen(function* () {
      const resolved = yield* files.realPath(directory);
      if (
        roots.some(
          (root) => !outside(root, directory) || !outside(root, resolved),
        )
      )
        return yield* Effect.fail(unavailable());
      yield* trustedInterpreter(resolved, roots);
    }),
  );
  return { directories, roots };
});

const resolveCommand = Effect.fn("WorkerMcp.resolveCommand")(function* (
  input: LaunchInput,
) {
  const { directories, roots } = yield* trustedDirectories(input);
  const files = yield* FileSystem.FileSystem;
  const candidates = yield* Effect.forEach(directories, (directory) =>
    files
      .realPath(join(directory, "maia"))
      .pipe(Effect.catch(() => Effect.undefined)),
  );
  const command = candidates.find((path) => path !== undefined);
  if (command === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "Worker MCP cannot find an installed maia on the Node PATH.",
      ),
    );
  if (roots.some((root) => !outside(root, command)))
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "Worker MCP cannot execute maia from the writable worktree.",
      ),
    );
  const info = yield* files.stat(command);
  if (info.type !== "File") return yield* Effect.fail(unavailable());
  return command;
});

/**
 * Resolve the installed CLI before entering the worker cwd. The fixed shell
 * changes to / and execs it so a development launcher cannot select code
 * from the worker's checkout. The shell never interprets input as source.
 */
export const prepareWorkerMcp = (input: LaunchInput) =>
  resolveCommand(input).pipe(
    Effect.map((command): WorkerMcpLaunch => ({
      args: [
        "-c",
        'cd / && exec "$@"',
        "maia-worker-mcp",
        command,
        "mcp",
        "--worker",
      ],
      command: "/bin/sh",
    })),
    Effect.mapError((error) =>
      error instanceof NodeRuntimeError ? error : unavailable(),
    ),
    Effect.provide(NodeFileSystem.layer),
  );
