import {
  type SessionCreationOutcome,
  sessionExecutorKindSchema,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CliServices,
  type CommandContext,
  parseOptions,
  readDuration,
} from "../command-line/index.js";

/** One step of the smoke, in the shape of a doctor check. */
type DoctorCheck = {
  readonly code: string;
  readonly detail?: string;
  readonly next?: string;
  readonly ok: boolean;
};

/** What `maia doctor --smoke` runs: one throwaway Session of a Project on an executor. */
export type SmokeRequest = {
  readonly executor: string;
  readonly projectId: string;
  readonly timeoutSeconds: number;
};

const DEFAULT_TIMEOUT_SECONDS = 120;
const MAX_TIMEOUT_SECONDS = 3600;
const SMOKE_PROMPT = "Reply with the single word: ok.";
const SMOKE_TITLE = "maia doctor smoke";
const USAGE =
  "Doctor takes no arguments, or --smoke --project <id> --executor <id> [--timeout <duration>].";

const readTimeout = (value: string | undefined): number =>
  value === undefined
    ? DEFAULT_TIMEOUT_SECONDS
    : readDuration(value, "--timeout", { max: MAX_TIMEOUT_SECONDS, min: 1 });

/**
 * `--smoke --project <id> --executor <id> [--timeout <duration>]`, or
 * nothing for the plain checks. An option of the smoke without `--smoke`
 * fails, so a typo never runs the plain checks in its place.
 */
export const readSmokeRequest = (
  tokens: readonly string[],
): SmokeRequest | undefined => {
  if (tokens.length === 0) return undefined;
  const parsed = parseOptions(
    tokens,
    new Set(["--executor", "--project", "--timeout"]),
    new Set(["--smoke"]),
  );
  if (parsed.positionals.length > 0 || !parsed.flags.has("--smoke"))
    throw new CliArgumentError(USAGE);
  const projectId = parsed.options.get("--project");
  const executor = parsed.options.get("--executor");
  if (projectId === undefined || executor === undefined)
    throw new CliArgumentError(
      "Option '--smoke' needs '--project' and '--executor'.",
    );
  if (!sessionExecutorKindSchema.safeParse(executor).success)
    throw new CliArgumentError(
      "Option '--executor' must be an executor id, such as codex-cli or claude-code.",
    );
  const timeoutSeconds = readTimeout(parsed.options.get("--timeout"));
  return { executor, projectId, timeoutSeconds };
};

const failed = (code: string, detail: string, next?: string): DoctorCheck => ({
  code,
  detail,
  ...(next === undefined ? {} : { next }),
  ok: false,
});

/** Archives the throwaway Session at its current revision; a refusal says why. */
const archive = (
  context: CommandContext,
  sessionId: string,
): Effect.Effect<DoctorCheck, never, CliServices> =>
  Effect.gen(function* () {
    const { archiveSession, showSession } = context.dependencies;
    if (archiveSession === undefined)
      return failed("smoke.archive", "Session archive is unavailable.");
    const shown = yield* showSession(sessionId);
    if (!shown.ok) return failed("smoke.archive", shown.error.message);
    const archived = yield* archiveSession({
      expectedRevision: shown.value.session.revision,
      sessionId,
    });
    return archived.ok
      ? { code: "smoke.archive", detail: sessionId, ok: true }
      : failed(
          "smoke.archive",
          archived.error.message,
          `maia session archive ${sessionId}`,
        );
  });

/** Waits for the first turn; a turn that ends any other way than completed says why. */
const waitForReply = (
  context: CommandContext,
  turnId: string,
  timeoutSeconds: number,
): Effect.Effect<DoctorCheck, never, CliServices> =>
  Effect.gen(function* () {
    const { waitTurns } = context.dependencies;
    if (waitTurns === undefined)
      return failed("smoke.reply", "Turn wait is unavailable.");
    const waited = yield* waitTurns({
      mode: "all",
      timeoutMilliseconds: timeoutSeconds * 1000,
      turnIds: [turnId],
    });
    if (!waited.ok) return failed("smoke.reply", waited.error.message);
    const [turn] = waited.value.turns;
    if (!waited.value.satisfied || turn === undefined)
      return failed(
        "smoke.reply",
        `no reply within ${String(timeoutSeconds)}s`,
        `maia session turn wait ${turnId}`,
      );
    return turn.state === "completed"
      ? { code: "smoke.reply", detail: turnId, ok: true }
      : failed(
          "smoke.reply",
          turn.failure?.message ??
            `the turn ended ${turn.failureReason ?? turn.state}`,
        );
  });

/** Creates, starts and sends the first message through the SDK's creation plan. */
const start = (
  context: CommandContext,
  { executor, projectId }: SmokeRequest,
): Effect.Effect<SessionCreationOutcome | string, never, CliServices> =>
  Effect.gen(function* () {
    const { planSessions, runSessions } = context.dependencies;
    if (planSessions === undefined || runSessions === undefined)
      return "Session creation is unavailable.";
    const planned = yield* planSessions({
      projectId,
      session: { executor, title: SMOKE_TITLE },
      split: "whole",
      text: SMOKE_PROMPT,
    });
    if (!planned.ok) return planned.error.message;
    const ran = yield* runSessions(planned.value);
    if (!ran.ok) return ran.error.message;
    return ran.value[0] ?? "the Node started no Session";
  });

/** The start's check: passed once the first message went out, else the Node's reason. */
const startCheck = (
  outcome: SessionCreationOutcome,
  { executor, projectId }: SmokeRequest,
): DoctorCheck =>
  outcome.stage === "sent" && outcome.turnId !== undefined
    ? { code: "smoke.start", detail: `${executor} in ${projectId}`, ok: true }
    : failed(
        "smoke.start",
        outcome.error?.failure?.message ??
          outcome.error?.message ??
          "the Session did not start",
      );

/**
 * The smoke: starts a throwaway Session of the Project on the executor
 * with one short message, waits for the first reply within the timeout,
 * then archives the Session. Each step is one check, and a failed step
 * names why; the smoke archives a Session it created whatever the reply.
 */
export const runSmoke = (
  context: CommandContext,
  request: SmokeRequest,
): Effect.Effect<readonly DoctorCheck[], never, CliServices> =>
  Effect.gen(function* () {
    const outcome = yield* start(context, request);
    if (typeof outcome === "string") return [failed("smoke.start", outcome)];
    const started = startCheck(outcome, request);
    const reply =
      started.ok && outcome.turnId !== undefined
        ? [yield* waitForReply(context, outcome.turnId, request.timeoutSeconds)]
        : [];
    const archived =
      outcome.sessionId === undefined
        ? []
        : [yield* archive(context, outcome.sessionId)];
    return [started, ...reply, ...archived];
  });
