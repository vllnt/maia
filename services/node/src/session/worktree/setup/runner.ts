import { Effect, Option } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

import type {
  ContainedProcess,
  ContainedScriptRunner,
  ContainedServer,
  SessionWorktreeSetupInput,
  SessionWorktreeSetupRunner,
  SessionWorktreeSetupRunnerInput,
} from "./contract.js";
import { resolveSetupExecutable } from "./executable.js";
import {
  drainOutput,
  launchRequest,
  reportFailure,
  roleOf,
  runManaged,
  setupEnvironment,
  setupFailed,
  succeeded,
  wallTimeOf,
} from "./launch.js";

/** Ends the command at its wall-clock limit and fails the run. */
const stopAtTimeLimit = (milliseconds: number) =>
  Effect.timeoutOrElse({
    duration: milliseconds,
    orElse: () =>
      Effect.fail(
        makeNodeRuntimeError(
          "deadline_exceeded",
          "The contained command ran past its time limit and the Node stopped it.",
        ),
      ),
  });

/** The setup command resolved and confined, or the refusal: nothing has started yet. */
const containedLaunch = Effect.fn("SessionWorktree.containedLaunch")(function* (
  input: SessionWorktreeSetupRunnerInput,
  setup: SessionWorktreeSetupInput,
) {
  const pathValue = input.environment.PATH;
  const executable = yield* resolveSetupExecutable(input.fileSystem, {
    name: setup.command[0] ?? "",
    ...(pathValue === undefined ? {} : { pathValue }),
    worktreeRoot: setup.worktree.rootPath,
  });
  if (Option.isNone(executable))
    return yield* Effect.fail(
      setupFailed(`The Project ${roleOf(setup)} command was not found.`),
    );
  return yield* input.contain({
    arguments_: setup.command.slice(1),
    executable: executable.value,
    gitCommonDirectory: setup.worktree.gitCommonDirectory,
    gitCommonReadable: setup.gitCommonReadable,
    ...(setup.readOnlyWorktree === true ? { readOnlyWorktree: true } : {}),
    temporaryDirectory: setup.temporaryDirectory,
    worktreeRoot: setup.worktree.rootPath,
  });
});

const runContained = Effect.fn("SessionWorktree.runContained")(function* (
  input: SessionWorktreeSetupRunnerInput,
  setup: SessionWorktreeSetupInput,
) {
  const launch = yield* containedLaunch(input, setup);
  const environment = {
    ...setupEnvironment(input.environment, setup.temporaryDirectory),
    ...setup.environment,
  };
  const managed = yield* Effect.scoped(
    runManaged(
      input.manager,
      launchRequest(setup, launch, environment),
      setup.onSpawn,
    ),
  ).pipe(stopAtTimeLimit(wallTimeOf(setup)));
  return managed.exit;
});

/**
 * The contained script runner over the Node's process manager. Of the Node's
 * environment, the locale, user and PATH pass on, with the scratch folder as
 * home, and nothing else. The Node stops the command at its time limit.
 */
export const makeContainedScriptRunner =
  (input: SessionWorktreeSetupRunnerInput): ContainedScriptRunner =>
  (setup) =>
    runContained(input, setup);

const serveContained = Effect.fn("SessionWorktree.serveContained")(function* (
  input: SessionWorktreeSetupRunnerInput,
  setup: SessionWorktreeSetupInput,
) {
  const launch = yield* containedLaunch(input, setup);
  const environment = {
    ...setupEnvironment(input.environment, setup.temporaryDirectory),
    ...setup.environment,
  };
  const process_ = yield* input.manager.spawn(
    launchRequest(setup, launch, environment),
  );
  yield* setup.onSpawn;
  if (process_.control !== "process")
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "transport_failed",
        "The dev command received an invalid control authority.",
      ),
    );
  yield* Effect.forkScoped(drainOutput(process_));
  return { exit: process_.exit } satisfies ContainedProcess;
});

/** The contained server over the Node's process manager, with the same environment rules as setup. */
export const makeContainedServer =
  (input: SessionWorktreeSetupRunnerInput): ContainedServer =>
  (setup) =>
    serveContained(input, setup);

/** The Project setup over the contained script runner: an exit other than 0 fails the setup. */
export const setupRunnerOver =
  (run: ContainedScriptRunner): SessionWorktreeSetupRunner =>
  (setup) =>
    run(setup).pipe(
      Effect.flatMap((exit) =>
        succeeded(exit) ? Effect.void : reportFailure(setup, exit),
      ),
    );

export const makeSessionWorktreeSetupRunner = (
  input: SessionWorktreeSetupRunnerInput,
): SessionWorktreeSetupRunner =>
  setupRunnerOver(makeContainedScriptRunner(input));
