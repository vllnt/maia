import { sshCommandArguments } from "@maiaos/sdk/node/effect";
import {
  Config,
  Context,
  Data,
  Duration,
  Effect,
  Layer,
  Option,
  type PlatformError,
  type Scope,
  Stream,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import {
  type ChildProcessHandle,
  ChildProcessSpawner,
} from "effect/process/ChildProcessSpawner";

import {
  bootstrapArguments,
  encodedScriptBytes,
  SSH_HOST_PATTERN,
} from "../host/index.js";

const MAX_STDOUT_BYTES = 1024 * 1024;
/**
 * The script travels as one base64 argument, and Linux caps one argument at
 * 128 KiB (MAX_ARG_STRLEN); the bound leaves room for the bootstrap.
 */
export const MAX_ENCODED_SCRIPT_BYTES = 120 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;
const DEFAULT_DEADLINE = Duration.minutes(2);

export type RemoteScriptResult = {
  readonly exitCode: number;
  readonly stderr: string;
  readonly stdout: string;
};

export class RemoteCommandError extends Data.TaggedError("RemoteCommandError")<{
  readonly message: string;
  readonly reason:
    | "deadline_exceeded"
    | "output_too_large"
    | "script_too_large"
    | "spawn_failed";
}> {}

export type RemoteRunOptions = {
  /** Compresses the SSH channel; worth it for uploads. */
  readonly compress?: boolean;
  readonly deadline?: Duration.Input;
  /** Bytes for the script's standard input; none means end of file. */
  readonly stdin?: Stream.Stream<Uint8Array, PlatformError.PlatformError>;
};

type RemoteCommandService = {
  readonly run: (
    script: string,
    options?: RemoteRunOptions,
  ) => Effect.Effect<RemoteScriptResult, RemoteCommandError>;
  readonly spawn: (
    script: string,
  ) => Effect.Effect<ChildProcessHandle, RemoteCommandError, Scope.Scope>;
  readonly target: string;
};

/**
 * Runs POSIX scripts on one host. The SSH layer reaches a remote host
 * through `ssh` with the user's own configuration and keys, on a connection
 * of its own (never a shared ControlMaster); the local layer
 * runs the same bootstrap and script with `sh` on this machine (tests use it
 * with a temporary HOME). Neither forwards agents, ports or credentials.
 */
export class RemoteCommand extends Context.Service<
  RemoteCommand,
  RemoteCommandService
>()("@maiaos/node/remote/RemoteCommand") {}

type CommandFactory = (
  script: string,
  options: {
    readonly compress: boolean;
    readonly stdin: ChildProcess.CommandInput;
  },
) => ChildProcess.Command;

const spawnFailure = (target: string) => (error: PlatformError.PlatformError) =>
  new RemoteCommandError({
    message: `Could not run a command on ${target}: ${error.message}`,
    reason: "spawn_failed",
  });

const tooLarge = (target: string, limit: number) =>
  new RemoteCommandError({
    message: `${target} printed more than ${String(limit)} bytes.`,
    reason: "output_too_large",
  });

type Collected = {
  readonly bytes: number;
  readonly chunks: readonly Uint8Array[];
};

const collectBounded = (input: {
  readonly limit: number;
  readonly stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>;
  readonly target: string;
}) =>
  input.stream.pipe(
    Stream.mapError(spawnFailure(input.target)),
    Stream.runFoldEffect(
      (): Collected => ({ bytes: 0, chunks: [] }),
      (collected: Collected, chunk: Uint8Array) =>
        collected.bytes + chunk.byteLength > input.limit
          ? Effect.fail(tooLarge(input.target, input.limit))
          : Effect.succeed({
              bytes: collected.bytes + chunk.byteLength,
              chunks: [...collected.chunks, chunk],
            }),
    ),
    Effect.map(({ chunks }) => Buffer.concat(chunks).toString("utf8")),
  );

const deadlineExceeded = (target: string) =>
  new RemoteCommandError({
    message: `A command on ${target} exceeded its deadline.`,
    reason: "deadline_exceeded",
  });

const collectRun = (handle: ChildProcessHandle, target: string) =>
  Effect.all(
    [
      collectBounded({
        limit: MAX_STDOUT_BYTES,
        stream: handle.stdout,
        target,
      }),
      collectBounded({
        limit: MAX_STDERR_BYTES,
        stream: handle.stderr,
        target,
      }),
      handle.exitCode.pipe(Effect.mapError(spawnFailure(target))),
    ],
    { concurrency: "unbounded" },
  ).pipe(
    Effect.map(([stdout, stderr, exitCode]) => ({
      exitCode: Number(exitCode),
      stderr,
      stdout,
    })),
  );

/** Refuses, before anything runs, a script the remote shell could not receive. */
const boundedScript = (
  script: string,
): Effect.Effect<string, RemoteCommandError> =>
  encodedScriptBytes(script) > MAX_ENCODED_SCRIPT_BYTES
    ? Effect.fail(
        new RemoteCommandError({
          message: `A remote script needs ${String(encodedScriptBytes(script))} bytes as one argument; the limit is ${String(MAX_ENCODED_SCRIPT_BYTES)}.`,
          reason: "script_too_large",
        }),
      )
    : Effect.succeed(script);

type Spawn = (
  command: ChildProcess.Command,
) => Effect.Effect<ChildProcessHandle, RemoteCommandError, Scope.Scope>;

/** Runs one script to its end, within its deadline, keeping bounded output. */
const runScript =
  (target: string, factory: CommandFactory, spawn: Spawn) =>
  (script: string, options: RemoteRunOptions = {}) =>
    boundedScript(script).pipe(
      Effect.map((bounded) =>
        factory(bounded, {
          compress: options.compress ?? false,
          stdin: options.stdin ?? "ignore",
        }),
      ),
      Effect.flatMap(spawn),
      Effect.flatMap((handle) => collectRun(handle, target)),
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: options.deadline ?? DEFAULT_DEADLINE,
        orElse: () => Effect.fail(deadlineExceeded(target)),
      }),
    );

const makeService = (target: string, factory: CommandFactory) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner;
    const spawn: Spawn = (command) =>
      spawner.spawn(command).pipe(Effect.mapError(spawnFailure(target)));
    return RemoteCommand.of({
      run: runScript(target, factory, spawn),
      spawn: (script) =>
        boundedScript(script).pipe(
          Effect.map((bounded) =>
            factory(bounded, { compress: false, stdin: "pipe" }),
          ),
          Effect.flatMap(spawn),
        ),
      target,
    });
  });

const SSH_TARGET_PREFIX = "ssh:";

/** The destination `ssh` receives for a service's target label; none for a local one. */
export const sshDestination = (target: string): string | undefined =>
  target.startsWith(SSH_TARGET_PREFIX)
    ? target.slice(SSH_TARGET_PREFIX.length)
    : undefined;

/**
 * `ssh -- <host> sh -c '<bootstrap>' maia-remote <base64 script>`: the host
 * must match a strict pattern and follows `--`, so it can never become an
 * ssh option, and the remote shell sees no script text.
 */
export const sshRemoteCommand = (
  host: string,
): Layer.Layer<RemoteCommand, never, ChildProcessSpawner> =>
  Layer.effect(
    RemoteCommand,
    SSH_HOST_PATTERN.test(host)
      ? makeService(`${SSH_TARGET_PREFIX}${host}`, (script, options) =>
          ChildProcess.make(
            "ssh",
            sshCommandArguments({ compress: options.compress, host, script }),
            { stderr: "pipe", stdin: options.stdin, stdout: "pipe" },
          ),
        )
      : Effect.die(new TypeError("The SSH host is invalid.")),
  );

/**
 * Runs the bootstrap with the local `sh` and the given environment alone;
 * tests point HOME at a temporary directory.
 */
export const localRemoteCommand = (
  environment: Readonly<Record<string, string>>,
): Layer.Layer<RemoteCommand, never, ChildProcessSpawner> =>
  Layer.effect(
    RemoteCommand,
    makeService("local", (script, options) =>
      ChildProcess.make("sh", [...bootstrapArguments(script)], {
        env: environment,
        extendEnv: false,
        stderr: "pipe",
        stdin: options.stdin,
        stdout: "pipe",
      }),
    ),
  );

/** The host token a plan and a command give this machine: the flag that names it, which no SSH host name can match. */
export const LOCAL_HOST = "--local";

/**
 * The variables a local Node's scripts may see: what `systemctl --user`
 * and the shell need, and nothing else, so tokens in the caller's own
 * environment never reach a script.
 */
const LOCAL_VARIABLES = [
  "DBUS_SESSION_BUS_ADDRESS",
  "HOME",
  "LANG",
  "LOGNAME",
  "PATH",
  "SHELL",
  "USER",
  "XDG_CONFIG_HOME",
  "XDG_RUNTIME_DIR",
  "XDG_STATE_HOME",
] as const;

export const localEnvironment = Effect.forEach(LOCAL_VARIABLES, (name) =>
  Config.option(Config.String(name)).pipe(
    Effect.map((value) => Option.map(value, (text) => [name, text] as const)),
    Effect.orDie,
  ),
).pipe(
  Effect.map((entries) =>
    Object.fromEntries(entries.flatMap((entry) => Option.toArray(entry))),
  ),
);

/** The commands of one target: this machine for `LOCAL_HOST`, SSH for any other host. */
export const remoteCommandFor = (
  host: string,
): Layer.Layer<RemoteCommand, never, ChildProcessSpawner> =>
  host === LOCAL_HOST
    ? Layer.unwrap(Effect.map(localEnvironment, localRemoteCommand))
    : sshRemoteCommand(host);
