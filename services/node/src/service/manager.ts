import { isPlainAbsolutePath } from "@maiaos/sdk/node/effect";
import { Context, Duration, Effect, Layer, Option, Schedule } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { type ProcessResult, runProcess } from "../release/index.js";

import { EXIT_TIMEOUT_SECONDS } from "./definition.js";
import { ServiceError } from "./error.js";

const PROGRAM = "/bin/launchctl";
const CONFIGURATION_PROGRAM = "/usr/bin/getconf";
const DEADLINE = "30 seconds";

/**
 * The two questions the service code asks the operating system: one argument
 * list for its service manager, and the user's own temporary directory.
 */
export class ServiceManager extends Context.Service<
  ServiceManager,
  {
    readonly run: (
      arguments_: readonly string[],
    ) => Effect.Effect<ProcessResult, ServiceError>;
    /**
     * The system's answer for the per-user temporary directory: the one a
     * process of this user gets when no shell has set another, an app opened
     * from the file manager among them.
     */
    readonly temporaryDirectory: Effect.Effect<ProcessResult, ServiceError>;
  }
>()("@maiaos/node/service/ServiceManager") {}

/** Runs one system program: no shell, an empty environment. */
const ask = (name: string, program: string, arguments_: readonly string[]) =>
  runProcess(
    name,
    ChildProcess.make(program, arguments_, {
      env: {},
      extendEnv: false,
      stderr: "pipe",
      stdin: "ignore",
      stdout: "pipe",
    }),
    DEADLINE,
  ).pipe(
    Effect.mapError(
      ({ message }) => new ServiceError({ message, reason: "manager_failed" }),
    ),
  );

/** The one place the service code runs a system program. */
export const serviceManagerLayer: Layer.Layer<
  ServiceManager,
  never,
  ChildProcessSpawner
> = Layer.effect(
  ServiceManager,
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner;
    const withSpawner = Effect.provideService(ChildProcessSpawner, spawner);
    return ServiceManager.of({
      run: (arguments_) =>
        withSpawner(ask("the service manager", PROGRAM, arguments_)),
      temporaryDirectory: withSpawner(
        ask("the system configuration", CONFIGURATION_PROGRAM, [
          "DARWIN_USER_TEMP_DIR",
        ]),
      ),
    });
  }),
);

/** One service in the signed-in user's own domain; never the system's. */
export type ServiceTarget = { readonly label: string; readonly uid: number };

export type ServiceState = {
  readonly loaded: boolean;
  readonly pid?: number;
  readonly running: boolean;
};

const domainOf = (target: ServiceTarget): string => `gui/${String(target.uid)}`;

const nameOf = (target: ServiceTarget): string =>
  `${domainOf(target)}/${target.label}`;

const run = (arguments_: readonly string[]) =>
  ServiceManager.use((manager) => manager.run(arguments_));

/** Whether the manager holds the service, and whether its process runs. */
export const readState = (target: ServiceTarget) =>
  run(["print", nameOf(target)]).pipe(
    Effect.map(({ exitCode, stdout }): ServiceState => {
      const pid = /^\tpid = (\d+)$/mu.exec(stdout)?.[1];
      return exitCode === 0
        ? {
            loaded: true,
            ...(pid === undefined ? {} : { pid: Number(pid) }),
            running: /^\tstate = running$/mu.test(stdout),
          }
        : { loaded: false, running: false };
    }),
  );

/**
 * The user's temporary directory as the system names it, without the final
 * `/` it prints: the form the Node reads. Nothing when the system gave no
 * plain absolute path.
 */
export const readTemporaryDirectory = ServiceManager.use(
  (manager) => manager.temporaryDirectory,
).pipe(
  Effect.map(({ exitCode, stdout }) => {
    const directory = stdout.trim().replace(/\/$/u, "");
    return exitCode === 0 && isPlainAbsolutePath(directory)
      ? Option.some(directory)
      : Option.none();
  }),
  Effect.orElseSucceed(() => Option.none<string>()),
);

const failed = (what: string, result: ProcessResult, next = ""): ServiceError =>
  new ServiceError({
    message: `The service manager did not ${what} (exit ${String(result.exitCode)}): ${result.stderr.trim().split("\n")[0] ?? ""}${next}`,
    reason: "manager_failed",
  });

/** A refused load leaves the definition written; nothing here read whether the Node runs. A second install loads it. */
const LOAD_AGAIN =
  " The definition is in place and the Node may not be running: check with 'maia-node service show', then run the same 'maia-node service install' again to load it.";

/** Hands the definition to the manager, which starts the service now and at each login. */
export const load = (target: ServiceTarget, definitionPath: string) =>
  Effect.gen(function* () {
    yield* run(["enable", nameOf(target)]);
    const result = yield* run(["bootstrap", domainOf(target), definitionPath]);
    if (result.exitCode !== 0) {
      return yield* Effect.fail(
        failed(`load ${target.label}`, result, LOAD_AGAIN),
      );
    }
  });

/** Starts a loaded service whose process does not run; a refusal names the command to run by hand. */
export const kickstart = (target: ServiceTarget) =>
  Effect.gen(function* () {
    const result = yield* run(["kickstart", nameOf(target)]);
    if (result.exitCode !== 0) {
      return yield* Effect.fail(
        failed(
          `start ${target.label}`,
          result,
          ` Start it by hand: launchctl kickstart ${nameOf(target)}`,
        ),
      );
    }
  });

/**
 * Restarts a loaded service: `kickstart -k` stops the process it runs, if
 * any, and starts it again, so the Node starts on the version selected now.
 */
export const restart = (target: ServiceTarget) =>
  Effect.gen(function* () {
    const result = yield* run(["kickstart", "-k", nameOf(target)]);
    if (result.exitCode !== 0) {
      return yield* Effect.fail(failed(`restart ${target.label}`, result));
    }
  });

/**
 * How long `unload` reads the state again after `bootout`: launchd answers
 * before the job has ended, and gives the Node `EXIT_TIMEOUT_SECONDS` to
 * stop before it kills it.
 */
const STOPPED_WITHIN = Duration.seconds(EXIT_TIMEOUT_SECONDS + 5);
const STOPPED_POLL = Duration.millis(250);

/** Stops the service and takes it out of the manager; the state check decides, not the exit code. */
export const unload = (target: ServiceTarget) =>
  Effect.gen(function* () {
    const result = yield* run(["bootout", nameOf(target)]);
    const stopped = yield* readState(target).pipe(
      Effect.repeat({
        schedule: Schedule.spaced(STOPPED_POLL),
        until: (state) => !state.loaded,
      }),
      Effect.timeoutOption(STOPPED_WITHIN),
    );
    if (Option.isNone(stopped)) {
      return yield* Effect.fail(failed(`stop ${target.label}`, result));
    }
  });
