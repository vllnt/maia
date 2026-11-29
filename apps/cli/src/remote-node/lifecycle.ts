import type { LocalNodeStatusResult, ProtocolError } from "@maiaos/sdk";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

import {
  askToConfirm,
  CliArgumentError,
  type CliServices,
  type CommandContext,
  type CommandEffect,
  EXIT_CANCELLED,
  parseOptions,
  promptOrRefuse,
  readPipedPreview,
  reportError,
  requestedTwoPhaseMode,
  requireNoArguments,
  requirePositionals,
  TWO_PHASE_FLAGS,
  type TwoPhaseMode,
  writeSuccess,
} from "../command-line/index.js";
import { discoveryError, discoveryReason } from "../local-node/index.js";

import { ACTIVE_SESSIONS_QUERY } from "./reading.js";

/** How long a start waits for the Node to answer ready, and a restart for the old one to go. */
const START_DEADLINE = Duration.seconds(60);
const STOP_DEADLINE = Duration.seconds(60);
const POLL = Schedule.spaced(Duration.millis(250));
/**
 * The exit code `maia-node` gives for a failure worth a retry, such as a
 * profile lock that another Node still holds: one that starts and has not
 * published its descriptor yet, or one that stops and has not released it.
 */
const EXIT_TEMPORARY_FAILURE = 75;
/** The wait before a relaunch: 0.5 s, doubled per launch, at most 5 s. */
const relaunchDelay = (launches: number) =>
  Duration.millis(Math.min(500 * 2 ** (launches - 1), 5000));

class LifecycleError extends Data.TaggedError("LifecycleError")<{
  readonly error: ProtocolError;
}> {}

const fail = (code: string, message: string, retryable: boolean) =>
  new LifecycleError({ error: { code, message, retryable } });

const nodeCommand = (context: CommandContext, words: string): string =>
  `${context.profile === undefined ? "maia" : `maia --profile ${context.profile}`} ${words}`;

const nodeStart = (context: CommandContext): string =>
  `maia-node${context.profile === undefined ? "" : ` --profile ${context.profile}`}`;

const readStatus = (context: CommandContext) =>
  Effect.suspend(() => context.dependencies.readStatus());

/**
 * What a status read finds: a ready Node, nothing at all, or a Node that is
 * there but unsettled (starting or stopping, so discovery cannot confirm its
 * identity yet). A Node that refuses, or a profile this machine cannot
 * resolve, fails with the discovery's own error: a launch cannot fix it.
 */
type Presence =
  | { readonly status: LocalNodeStatusResult; readonly tag: "ready" }
  | { readonly tag: "absent" | "unsettled" };

const observe = (context: CommandContext) =>
  readStatus(context).pipe(
    Effect.map((status): Presence => ({ status, tag: "ready" })),
    Effect.catch((error) => {
      const reason = discoveryReason(error);
      const refusal = discoveryError(error);
      if (reason === "transport_failed")
        return Effect.succeed<Presence>({ tag: "absent" });
      if (reason !== "discovery_invalid" && refusal !== undefined)
        return Effect.fail(new LifecycleError({ error: refusal }));
      return Effect.succeed<Presence>({ tag: "unsettled" });
    }),
  );

/** Polls until the Node answers ready or nothing is there. */
const settled = (context: CommandContext) =>
  observe(context).pipe(
    Effect.repeat({
      schedule: POLL,
      until: (presence) => presence.tag !== "unsettled",
    }),
  );

const notReady = () => fail("node_unavailable", "not ready", true);

/** Polls until the Node answers ready; discovery and status stay the SDK's. */
const answersReady = (context: CommandContext) =>
  readStatus(context).pipe(
    Effect.mapError(notReady),
    Effect.flatMap((status) =>
      status.lifecycle === "ready"
        ? Effect.succeed(status)
        : Effect.fail(notReady()),
    ),
    Effect.retry({ schedule: POLL }),
  );

type Started = {
  readonly launched: boolean;
  readonly status: LocalNodeStatusResult;
};

type Outcome =
  | { readonly code: number; readonly tag: "exited" }
  | { readonly status: LocalNodeStatusResult; readonly tag: "ready" };

/** One launch: a ready Node, or the exit code of a process that ended before readiness. */
const launchOnce = (context: CommandContext) =>
  Effect.scoped(
    Effect.gen(function* () {
      const start = context.dependencies.startLocalNode;
      if (start === undefined)
        return yield* new CliArgumentError("This CLI cannot start a Node.");
      const launched = yield* start(context.profile).pipe(
        Effect.mapError((error) =>
          fail("node_unavailable", error.message, false),
        ),
      );
      return yield* answersReady(context).pipe(
        Effect.map((status): Outcome => ({ status, tag: "ready" })),
        Effect.raceFirst(
          Effect.map(launched.exited, (code): Outcome => ({
            code,
            tag: "exited",
          })),
        ),
      );
    }),
  );

const exitedEarly = (context: CommandContext, code: number) =>
  fail(
    "node_unavailable",
    `The Node did not start: maia-node exited with code ${String(code)} before it was ready. Run '${nodeStart(context)}' to see why.`,
    true,
  );

/**
 * Waits while a Node starts or stops, and launches one while nothing is
 * there. A launch that exits with a temporary failure lost the profile lock
 * to a Node that starts or stops, so the loop looks again after a backoff; a
 * Node that then answers counts as running, not as launched. Any other exit
 * fails at once. `launched` reports whether this command's own launch was the
 * one that came up ready; when two starts race, both may say so.
 */
const startUntilReady = (
  context: CommandContext,
  launches = 0,
): Effect.Effect<Started, CliArgumentError | LifecycleError, CliServices> =>
  Effect.gen(function* () {
    const presence = yield* settled(context);
    if (presence.tag === "ready")
      return { launched: false, status: presence.status };
    const outcome = yield* launchOnce(context);
    if (outcome.tag === "ready")
      return { launched: true, status: outcome.status };
    if (outcome.code !== EXIT_TEMPORARY_FAILURE)
      return yield* exitedEarly(context, outcome.code);
    yield* Effect.sleep(relaunchDelay(launches + 1));
    return yield* startUntilReady(context, launches + 1);
  });

/** The running Node unchanged, or one this command starts and waits for. */
const ensureRunning = (context: CommandContext) =>
  startUntilReady(context).pipe(
    Effect.timeoutOrElse({
      duration: START_DEADLINE,
      orElse: () =>
        Effect.fail(
          fail(
            "deadline_exceeded",
            `The Node did not answer ready within ${String(Duration.toSeconds(START_DEADLINE))} s; '${nodeCommand(context, "node status")}' shows where it stands.`,
            true,
          ),
        ),
    }),
  );

const instanceOf = (status: LocalNodeStatusResult) => ({
  instanceId: status.instanceId,
  lifecycle: status.lifecycle,
  profile: status.profile,
  ...(status.version === undefined ? {} : { version: status.version }),
});

/** A leaf that reports its Node failures, and leaves usage errors to the dispatcher. */
const guarded = (
  program: Effect.Effect<
    number,
    CliArgumentError | LifecycleError,
    CliServices
  >,
  context: CommandContext,
): CommandEffect =>
  Effect.suspend(() => program).pipe(
    Effect.catchTag("LifecycleError", ({ error }) =>
      Effect.sync(() => reportError(error, context)),
    ),
  );

/**
 * `maia node start`: a running Node stays unchanged and the command says so;
 * otherwise it launches `maia-node` in the background and waits until the
 * Node answers ready.
 */
export const runNodeStart = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  guarded(
    Effect.gen(function* () {
      requireNoArguments(tokens, "Start");
      const { launched, status } = yield* ensureRunning(context);
      const result = { ...instanceOf(status), started: launched };
      writeSuccess({ command: "node.start", result }, context, () =>
        launched
          ? `Started the Node of profile ${status.profile} (instance ${status.instanceId}).\n`
          : `The Node of profile ${status.profile} is already running (instance ${status.instanceId}); nothing changed.\n`,
      );
      return 0;
    }),
    context,
  );

type CutSession = {
  readonly id: string;
  readonly projectId: string;
  readonly state: string;
};

/** What a restart would cut: the Node it stops and the Sessions that hold or wait for a runtime. */
type RestartPreview = {
  readonly instanceId: string;
  readonly profile: string;
  readonly sessions: readonly CutSession[];
};

const notRunning = (context: CommandContext) =>
  fail(
    "node_unavailable",
    `No Node of this profile answers ready, so nothing restarts. Start it: ${nodeCommand(context, "node start")}`,
    true,
  );

const previewRestart = (context: CommandContext) =>
  Effect.gen(function* () {
    const presence = yield* observe(context);
    if (presence.tag !== "ready") return yield* notRunning(context);
    const { status } = presence;
    const listed = yield* context.dependencies.listSessions(
      ACTIVE_SESSIONS_QUERY,
    );
    if (!listed.ok) return yield* new LifecycleError({ error: listed.error });
    return {
      instanceId: status.instanceId,
      profile: status.profile,
      sessions: listed.value.items.map(({ id, projectId, state }) => ({
        id,
        projectId,
        state,
      })),
    } satisfies RestartPreview;
  });

const invalidPreview = () =>
  new CliArgumentError(
    "The piped preview is invalid; pipe the output of 'maia --json node restart --dry-run'.",
  );

const isCutSession = (value: unknown): value is CutSession =>
  typeof value === "object" &&
  value !== null &&
  ["id", "projectId", "state"].every(
    (key) => typeof Reflect.get(value, key) === "string",
  );

/** The preview a person or a script piped back to `--confirm-stdin`. */
const pipedRestart = (piped: object): RestartPreview => {
  const instanceId: unknown = Reflect.get(piped, "instanceId");
  const profile: unknown = Reflect.get(piped, "profile");
  const sessions: unknown = Reflect.get(piped, "sessions");
  if (
    typeof instanceId !== "string" ||
    typeof profile !== "string" ||
    !Array.isArray(sessions) ||
    !sessions.every(isCutSession)
  )
    throw invalidPreview();
  return { instanceId, profile, sessions };
};

const sessionKey = (sessions: readonly CutSession[]): string =>
  sessions
    .map(({ id }) => id)
    .toSorted()
    .join(",");

const previewText = (preview: RestartPreview): string => {
  const head = `Restart the Node of profile ${preview.profile} (instance ${preview.instanceId}).\n`;
  if (preview.sessions.length === 0)
    return `${head}No Session is active; the restart cuts none.\n`;
  const rows = preview.sessions.map(
    ({ id, projectId, state }) => `  ${id}  ${state}  ${projectId}\n`,
  );
  return `${head}It cuts ${String(preview.sessions.length)} active Session${preview.sessions.length === 1 ? "" : "s"}:\n${rows.join("")}`;
};

const changed = (context: CommandContext) =>
  fail(
    "storage_conflict",
    `The Node or its active Sessions changed after the preview; nothing restarted. Preview again: ${nodeCommand(context, "node restart --dry-run")}`,
    false,
  );

/** Polls until the previewed Node no longer answers, or another instance does. */
const awaitStopped = (context: CommandContext, instanceId: string) =>
  readStatus(context).pipe(
    Effect.map((status) => status.instanceId === instanceId),
    Effect.orElseSucceed(() => false),
    Effect.repeat({ schedule: POLL, until: (serving) => !serving }),
    Effect.timeoutOrElse({
      duration: STOP_DEADLINE,
      orElse: () =>
        Effect.fail(
          fail(
            "deadline_exceeded",
            `The Node did not stop within ${String(Duration.toSeconds(STOP_DEADLINE))} s; '${nodeCommand(context, "node status")}' shows where it stands.`,
            true,
          ),
        ),
    }),
  );

/**
 * Stops the previewed Node and starts it again while the Node and its active
 * Sessions match the preview; any change refuses before the stop.
 */
const confirmRestart = (context: CommandContext, preview: RestartPreview) =>
  Effect.gen(function* () {
    const shutdown = context.dependencies.shutdownNode;
    if (shutdown === undefined)
      return yield* new CliArgumentError("This CLI cannot restart a Node.");
    const now = yield* previewRestart(context);
    if (
      now.instanceId !== preview.instanceId ||
      sessionKey(now.sessions) !== sessionKey(preview.sessions)
    )
      return yield* changed(context);
    const stopped = yield* shutdown();
    if (!stopped.ok) return yield* new LifecycleError({ error: stopped.error });
    yield* awaitStopped(context, preview.instanceId);
    const { status } = yield* ensureRunning(context);
    const result = {
      ...instanceOf(status),
      previousInstanceId: preview.instanceId,
      sessionsCut: preview.sessions.length,
    };
    writeSuccess(
      { command: "node.restart", result },
      context,
      () =>
        `Restarted the Node of profile ${status.profile} (instance ${status.instanceId}); ${String(preview.sessions.length)} Session${preview.sessions.length === 1 ? "" : "s"} cut.\n`,
    );
    return 0;
  });

const restartQuestion = (preview: RestartPreview): string =>
  preview.sessions.length === 0
    ? "Restart the Node?"
    : `Restart the Node and cut ${String(preview.sessions.length)} Session${preview.sessions.length === 1 ? "" : "s"}?`;

/**
 * `maia node restart`: previews the Sessions a restart cuts, then needs a
 * confirmation: a person at a terminal, `--yes`, or the preview piped back to
 * `--confirm-stdin`. Without a person or a flag it shows the preview and
 * refuses (exit 64).
 */
export const runNodeRestart = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  guarded(
    Effect.gen(function* () {
      const parsed = parseOptions(tokens, new Set(), new Set(TWO_PHASE_FLAGS));
      requirePositionals(parsed.positionals, 0);
      const requested = requestedTwoPhaseMode(parsed.flags);
      if (requested === "confirm-stdin")
        return yield* confirmRestart(
          context,
          pipedRestart(yield* readPipedPreview(context)),
        );
      const preview = yield* previewRestart(context);
      if (!context.json || requested === "dry-run")
        writeSuccess(
          { command: "node.restart.preview", result: preview },
          context,
          () => previewText(preview),
        );
      if (requested === "dry-run") return 0;
      return yield* confirmedRestart(context, preview, requested);
    }),
    context,
  );

/** A person at a terminal answers; `--yes` confirms; with neither the leaf refuses (exit 64). */
const confirmedRestart = (
  context: CommandContext,
  preview: RestartPreview,
  requested: TwoPhaseMode | undefined,
) =>
  Effect.gen(function* () {
    const mode = requested ?? promptOrRefuse(context);
    if (
      mode === "prompt" &&
      !(yield* askToConfirm(context, restartQuestion(preview)))
    ) {
      context.io.stderr("Cancelled; nothing changed.\n");
      return EXIT_CANCELLED;
    }
    return yield* confirmRestart(context, preview);
  });
