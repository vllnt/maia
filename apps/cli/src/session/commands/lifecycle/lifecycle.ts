import type {
  Session,
  SessionResumeResult,
  SessionStartResult,
  SessionStopResult,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  type ParsedOptions,
  parseOptions,
  parseOptionsWith,
  readDuration,
  readExpectedRevision,
  readOptionalRevision,
  readWaitTimeoutSeconds,
  requirePositionals,
  writeNodeResult,
} from "../../../command-line/index.js";
import { changeAtRevision } from "../../../local-node/index.js";
import type { StartSessionInput } from "../../client/index.js";
import { formatSessionShow, writeSessionResult } from "../../output/index.js";

const EXIT_DEADLINE = 74;

export const summarizeSessionLifecycle = (
  result: SessionResumeResult | SessionStartResult | SessionStopResult,
) => ({
  delivery: result.delivery,
  receipt: result.receipt,
  revision: result.session.revision,
  sessionId: result.session.id,
  state: result.session.state,
});

const readWaitInput = (tokens: readonly string[]) => {
  const parsed = parseOptionsWith(tokens, {
    allowed: new Set(["--activity", "--timeout", "--until"]),
    allowedFlags: new Set(),
    repeatable: new Set(["--activity", "--until"]),
  });
  requirePositionals(parsed.positionals, 1);
  const [sessionId] = parsed.positionals;
  const states = parsed.options.get("--until")?.split(",");
  const activities = parsed.options.get("--activity")?.split(",");
  if (
    sessionId === undefined ||
    (states === undefined && activities === undefined)
  )
    throw new CliArgumentError(
      "Name the Session and the states ('--until') or activities ('--activity') to wait for.",
    );
  return {
    ...(activities === undefined ? {} : { activities }),
    sessionId,
    ...(states === undefined ? {} : { states }),
    timeoutMilliseconds:
      readWaitTimeoutSeconds(parsed.options.get("--timeout")) * 1000,
  };
};

/**
 * `maia session wait <session-id> [--until <state>[,<state>...]] [--activity <activity>[,<activity>...]] [--timeout <duration>]`:
 * blocks until the Session is in any named state or activity (both may repeat); exits
 * 74 when the timeout ends first.
 */
export const runSessionWait = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = readWaitInput(tokens);
    const { waitSession } = context.dependencies;
    if (waitSession === undefined)
      throw new CliArgumentError("Session wait is unavailable.");
    const result = yield* waitSession(input);
    const code = writeNodeResult(result, context, {
      toResult: (value) => ({ command: "session.wait", result: value }),
      toText: ({ result: waited }) => formatSessionShow(waited),
    });
    return result.ok && !result.value.satisfied ? EXIT_DEADLINE : code;
  });

/** The Session a lifecycle command names, and its command ID when given. */
const readLifecycleTarget = (
  parsed: ParsedOptions,
): Omit<StartSessionInput, "expectedRevision"> => {
  const sessionId = parsed.positionals[0];
  if (sessionId === undefined) {
    throw new CliArgumentError("The session identifier is missing.");
  }
  const commandId = parsed.options.get("--command-id");
  return { sessionId, ...(commandId === undefined ? {} : { commandId }) };
};

const readLifecycleInput = (parsed: ParsedOptions): StartSessionInput => ({
  ...readLifecycleTarget(parsed),
  expectedRevision: readExpectedRevision(
    parsed.options.get("--expected-revision"),
  ),
});

export const parseSessionLifecycle = (
  tokens: readonly string[],
  flags: ReadonlySet<string> = new Set(),
): {
  readonly flags: ReadonlySet<string>;
  readonly input: StartSessionInput;
} => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-revision"]),
    flags,
  );
  requirePositionals(parsed.positionals, 1);
  return { flags: parsed.flags, input: readLifecycleInput(parsed) };
};

const RUNNING_DEADLINE_MILLISECONDS = 120_000;

/** The flags of a wait: `--no-wait` turns it off; `--wait`, its old opt-in on `session start`, changes nothing. */
const WAIT_FLAGS = new Set(["--no-wait", "--wait"]);

/**
 * Whether a start or resume waits for the Session to run, and how long: it
 * waits unless `--no-wait`, for `--timeout` seconds, else two minutes.
 */
const readWait = (parsed: ParsedOptions) => {
  const wait = !parsed.flags.has("--no-wait");
  const timeout = parsed.options.get("--timeout");
  const clash = timeout === undefined ? "--wait" : "--timeout";
  if (!wait && (timeout !== undefined || parsed.flags.has("--wait")))
    throw new CliArgumentError(`Option '${clash}' conflicts with '--no-wait'.`);
  return {
    deadlineMilliseconds:
      timeout === undefined
        ? RUNNING_DEADLINE_MILLISECONDS
        : readDuration(timeout, "--timeout", { max: 3600, min: 1 }) * 1000,
    wait,
  };
};

/** What `session start` names: the Session, the revision when given, and its wait. */
const readStartInput = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-revision", "--timeout"]),
    WAIT_FLAGS,
  );
  requirePositionals(parsed.positionals, 1);
  return {
    ...readWait(parsed),
    named: readOptionalRevision(parsed.options),
    target: readLifecycleTarget(parsed),
  };
};

/** What `session resume` names: the Session at its revision, and its wait. */
export const readResumeInput = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-revision", "--timeout"]),
    new Set(["--no-wait"]),
  );
  requirePositionals(parsed.positionals, 1);
  return { ...readWait(parsed), input: readLifecycleInput(parsed) };
};

/**
 * `maia session start <session-id>`: without `--expected-revision` it reads
 * the Session's revision, then starts at it, and returns once the Session runs
 * or stops, as `session resume` does; `--no-wait` returns while it starts.
 */
export const runSessionStart = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { deadlineMilliseconds, named, target, wait } =
      readStartInput(tokens);
    const { showSession, startSession } = context.dependencies;
    const waiter = waiterOf(context, wait, "start");
    const result = yield* changeAtRevision(named, {
      change: (expectedRevision) =>
        startSession({ ...target, expectedRevision }),
      read: () => showSession(target.sessionId),
      retry: `session start ${target.sessionId}`,
      revisionOf: ({ session }) => ({ ok: true, value: session.revision }),
    });
    if (waiter === undefined || !result.ok)
      return writeSessionResult(result, context, (value) => ({
        command: "session.start",
        result: summarizeSessionLifecycle(value),
      }));
    return yield* waitUntilRunning(result.value, context, {
      deadlineMilliseconds,
      waiter,
    });
  });

type Waiter = NonNullable<
  CommandContext["dependencies"]["awaitSessionRunning"]
>;

/**
 * The wait a start or resume makes, none under `--no-wait`; the CLI refuses
 * a wait it cannot make before any request.
 */
export const waiterOf = (
  context: CommandContext,
  wait: boolean,
  verb: "resume" | "start",
): undefined | Waiter => {
  if (!wait) return undefined;
  const { awaitSessionRunning } = context.dependencies;
  if (awaitSessionRunning === undefined)
    throw new CliArgumentError(`Session ${verb} is unavailable.`);
  return awaitSessionRunning;
};

const EXIT_NOT_RUNNING = 70;

const EXIT_STILL_STARTING = 74;

/**
 * The exit of a wait that ended short of a running Session: it stopped,
 * failed or the Node stopped retrying its recovery, else the deadline came.
 */
const exitShortOfRunning = ({ recovery, state }: Session): number =>
  state === "failed" || state.startsWith("stop") || recovery !== undefined
    ? EXIT_NOT_RUNNING
    : EXIT_STILL_STARTING;

/**
 * `session start` and `session resume`: reports the Session once it runs or
 * stops, or its state at the deadline, under the command that sent it.
 */
export const waitUntilRunning = (
  started: SessionResumeResult | SessionStartResult,
  context: CommandContext,
  {
    deadlineMilliseconds,
    waiter,
  }: { readonly deadlineMilliseconds: number; readonly waiter: Waiter },
): CommandEffect =>
  Effect.gen(function* () {
    const awaited = yield* waiter({
      deadlineMilliseconds,
      sessionId: started.session.id,
    });
    const code = writeSessionResult(awaited, context, (session) => ({
      command: started.method,
      result: {
        ...summarizeSessionLifecycle(started),
        ...(session.recovery === undefined
          ? {}
          : { recovery: session.recovery }),
        revision: session.revision,
        state: session.state,
      },
    }));
    return code !== 0 || !awaited.ok || awaited.value.state === "running"
      ? code
      : exitShortOfRunning(awaited.value);
  });
