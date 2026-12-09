import {
  type ConnectionDetectResult,
  type ConnectionListResult,
  type DetectedExecutor,
  EXECUTOR_IDS,
  type SessionCreationOutcome,
  sessionExecutorKindSchema,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  CliArgumentError,
  cliBuildCommit,
  type CliServices,
  type CommandContext,
  type CommandEffect,
  LOCAL_NODE,
  parseOptions,
  readDuration,
  writeSuccess,
} from "../command-line/index.js";
import {
  type CliNodeEffect,
  discoveryOptionsFor,
} from "../local-node/index.js";

/** One check that changes nothing; a failed one names the next command to run. */
export type DoctorCheck = {
  readonly code: string;
  readonly detail?: string;
  readonly next?: string;
  readonly ok: boolean;
};

/** Where a check ran: this machine, or the Node `--node` names (the local Node by default). */
export type DoctorScope = "machine" | "node";

export type CliDoctorResult = {
  readonly checks: readonly (DoctorCheck & { readonly scope: DoctorScope })[];
  readonly command: "doctor";
  /** The remote Node the `node` checks reached; absent for this machine's Node. */
  readonly node?: string;
  readonly ok: boolean;
  readonly version: string;
};

const EXIT_FAILED = 70;

/** The words `maia integration` and `maia login` use for an executor. */
const vendorWords = (
  executor: DetectedExecutor["executor"],
): { readonly integration: string; readonly login: string } =>
  executor === EXECUTOR_IDS.codex
    ? { integration: "codex", login: "codex" }
    : { integration: EXECUTOR_IDS.claudeCode, login: "claude" };

/** The Node's answer, or nothing when it failed: doctor reports, never throws. */
const answer = <TValue>(effect: CliNodeEffect<TValue> | undefined) =>
  effect === undefined
    ? Effect.undefined
    : Effect.map(
        Effect.orElseSucceed(effect, () => ({ ok: false as const })),
        (result) => (result.ok ? result.value : undefined),
      );

const hasAccount = (
  item: DetectedExecutor,
  connections: ConnectionListResult | undefined,
): boolean =>
  item.connection?.state === "enabled" ||
  (connections?.items ?? []).some(
    (connection) =>
      connection.executor === item.executor && connection.state === "enabled",
  );

/**
 * The Node's render of Codex's prompt with the worker keys (D-105): a Codex
 * that ignores them sends every worker its Skills list again.
 */
const workerPromptChecks = (
  item: DetectedExecutor,
  version: string | undefined,
): readonly DoctorCheck[] => {
  const code = `${item.executor}.worker-prompt`;
  switch (item.workerPrompt) {
    case undefined:
      return [];
    case "ok":
      return [{ code, ok: true }];
    case "inconclusive":
      return [{ code, detail: "probe inconclusive", ok: true }];
    case "failed":
      return [
        {
          code,
          detail: `skills.* keys no longer honored by ${version === undefined ? "this Codex" : `Codex ${version}`}`,
          next: "update Maia",
          ok: false,
        },
      ];
  }
};

const vendorChecks = (
  item: DetectedExecutor,
  connections: ConnectionListResult | undefined,
): readonly DoctorCheck[] => {
  const { integration, login } = vendorWords(item.executor);
  if (!item.binary.found)
    return [{ code: item.executor, detail: "not installed", ok: true }];
  return [
    {
      code: `${item.executor}.account`,
      next: `maia setup, or maia login ${login}`,
      ok: hasAccount(item, connections),
    },
    {
      code: `${item.executor}.executable`,
      next: `maia integration plan ${integration}`,
      ok: item.executableApproved,
    },
    ...workerPromptChecks(item, item.binary.version),
  ].map((check) =>
    check.ok && check.detail === undefined
      ? { code: check.code, ok: true }
      : check,
  );
};

/** A failed `session-cli` check: why, in one sentence, and the fix. */
const sessionCliFailed = (detail: string, next: string): DoctorCheck => ({
  code: "session-cli",
  detail,
  next,
  ok: false,
});

/** The maia a Session runs as one check. */
const sessionCliCheck = (
  sessionCli: NonNullable<ConnectionDetectResult["sessionCli"]>,
): DoctorCheck => {
  switch (sessionCli.state) {
    case "missing":
      return sessionCliFailed(
        "Sessions find no maia on the Node's PATH",
        "install the Maia CLI on the Node's PATH, then restart the Node",
      );
    case "broken":
      return sessionCliFailed(
        `the maia Sessions run, ${sessionCli.path}, does not start`,
        `fix or remove ${sessionCli.path}, then restart the Node`,
      );
    case "mismatched":
      return sessionCliFailed(
        `the maia Sessions run, ${sessionCli.path}, ${sessionCli.version === undefined ? "names no version" : `is ${sessionCli.version}`} and this Node is ${sessionCli.nodeVersion}`,
        `put this Node's maia first on its PATH or remove ${sessionCli.path}, then restart the Node`,
      );
    case "ok":
      return { code: "session-cli", detail: sessionCli.path, ok: true };
  }
};

/** The maia a Session runs; a Node too old to report it adds no check. */
const sessionCliChecks = (
  sessionCli: ConnectionDetectResult["sessionCli"],
): readonly DoctorCheck[] =>
  sessionCli === undefined ? [] : [sessionCliCheck(sessionCli)];

const nodeChecks = (
  detected: ConnectionDetectResult | undefined,
  connections: ConnectionListResult | undefined,
): readonly DoctorCheck[] => {
  if (detected === undefined)
    return [{ code: "vendors", next: "maia connection detect", ok: false }];
  const checks = detected.executors.flatMap((item) =>
    vendorChecks(item, connections),
  );
  const usable = detected.executors.some(
    (item) =>
      item.binary.found &&
      item.executableApproved &&
      hasAccount(item, connections),
  );
  return [
    ...checks,
    ...sessionCliChecks(detected.sessionCli),
    ...(usable
      ? []
      : [
          {
            code: "worker",
            detail: "no Claude Code or Codex worker is ready",
            next: "install Claude Code or Codex, then maia setup",
            ok: false,
          },
        ]),
  ];
};

const formatDoctor = (result: CliDoctorResult): string =>
  `Maia doctor ${result.ok ? "ok" : "failed"}${result.node === undefined ? "" : ` (Node ${result.node})`}\n${result.checks
    .map(
      (check) =>
        `  ${check.code}${check.scope === "machine" ? " (this machine)" : ""}: ${check.ok ? "ok" : "failed"}${check.detail === undefined ? "" : ` (${check.detail})`}${check.ok || check.next === undefined ? "" : `; next: ${check.next}`}\n`,
    )
    .join("")}`;

const foldersLine = (folder: string, rooted: boolean): string =>
  rooted
    ? `  folders (this machine): every file of the profile in ${folder} (runtime.root)\n`
    : `  folders (this machine): socket and token in ${folder}; database and logs in the platform state folder\n`;

/**
 * Where this CLI looks for this machine's Node, for a person: JSON carries
 * no paths. `MAIA_HOME` moves none of the Node's files; `runtime.root` in
 * `config.toml` keeps them all in one folder.
 */
const readFolders = (context: CommandContext): Effect.Effect<string> =>
  context.json || (context.node !== undefined && context.node !== LOCAL_NODE)
    ? Effect.succeed("")
    : discoveryOptionsFor(context.profile).pipe(
        Effect.flatMap((options) =>
          Effect.promise(() => import("@maiaos/sdk/node/effect")).pipe(
            Effect.flatMap((sdk) => sdk.localNodeRuntimeDirectory(options)),
            Effect.map((folder) =>
              folder === undefined
                ? ""
                : foldersLine(
                    folder,
                    options.runtimeRootOverride !== undefined,
                  ),
            ),
          ),
        ),
        Effect.orElseSucceed(() => ""),
      );

/** The Node's lifecycle, or nothing when it does not answer. */
const readLifecycle = (
  dependencies: CommandContext["dependencies"],
): Effect.Effect<string | undefined, never, CliServices> =>
  Effect.map(
    Effect.option(
      Effect.map(
        Effect.suspend(() => dependencies.readStatus()),
        (node) => node.lifecycle,
      ),
    ),
    Option.getOrUndefined,
  );

const nodeCheck = (lifecycle: string | undefined): DoctorCheck =>
  lifecycle === undefined
    ? {
        code: "node",
        next: "maia-node",
        ok: false,
      }
    : { code: "node", detail: lifecycle, ok: true };

/** What `maia doctor --smoke` runs: one throwaway Session of a Project on an executor. */
type SmokeRequest = {
  readonly executor: string;
  readonly projectId: string;
  readonly timeoutSeconds: number;
};

const DEFAULT_TIMEOUT_SECONDS = 120;
const MAX_TIMEOUT_SECONDS = 3600;
const SMOKE_PROMPT = "Reply with the single word: ok.";
const SMOKE_TITLE = "maia doctor smoke";
const USAGE =
  "Doctor takes no arguments, or --smoke --project <id> --harness <executor-id> [--timeout <duration>].";

const readTimeout = (value: string | undefined): number =>
  value === undefined
    ? DEFAULT_TIMEOUT_SECONDS
    : readDuration(value, "--timeout", { max: MAX_TIMEOUT_SECONDS, min: 1 });

/**
 * `--smoke --project <id> --harness <executor-id> [--timeout <duration>]`, or
 * nothing for the plain checks. An option of the smoke without `--smoke`
 * fails, so a typo never runs the plain checks in its place.
 */
const readSmokeRequest = (
  tokens: readonly string[],
): SmokeRequest | undefined => {
  if (tokens.length === 0) return undefined;
  const parsed = parseOptions(
    tokens,
    new Set(["--harness", "--project", "--timeout"]),
    new Set(["--smoke"]),
  );
  if (parsed.positionals.length > 0 || !parsed.flags.has("--smoke"))
    throw new CliArgumentError(USAGE);
  const projectId = parsed.options.get("--project");
  const executor = parsed.options.get("--harness");
  if (projectId === undefined || executor === undefined)
    throw new CliArgumentError(
      "Option '--smoke' needs '--project' and '--harness'.",
    );
  if (!sessionExecutorKindSchema.safeParse(executor).success)
    throw new CliArgumentError(
      "Option '--harness' must be an executor id, such as codex-cli or claude-code.",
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
const runSmoke = (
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

/** Every check; the vendor checks, or the smoke when asked, need a Node that answers. */
const readChecks = (
  context: CommandContext,
  smoke: SmokeRequest | undefined,
): Effect.Effect<readonly DoctorCheck[], never, CliServices> =>
  Effect.gen(function* () {
    const { dependencies, version } = context;
    const lifecycle = yield* readLifecycle(dependencies);
    const commit = cliBuildCommit();
    const base: readonly DoctorCheck[] = [
      {
        code: "cli",
        detail:
          commit === undefined ? version : `${version} (commit ${commit})`,
        ok: true,
      },
      nodeCheck(lifecycle),
    ];
    if (lifecycle === undefined) return base;
    if (smoke !== undefined)
      return [...base, ...(yield* runSmoke(context, smoke))];
    const detected =
      (yield* answer(dependencies.detectConnections?.({ sessionCli: true }))) ??
      (yield* answer(dependencies.detectConnections?.({})));
    const connections = yield* answer(
      dependencies.listConnections?.({ limit: 100 }),
    );
    return [...base, ...nodeChecks(detected, connections)];
  });

/**
 * `maia doctor`: checks, changing nothing, of this CLI, the Node, the vendor CLIs,
 * their accounts and approved executables. Doctor calls no model.
 * `maia doctor --smoke --project <id> --harness <executor-id>` instead starts a
 * throwaway Session there, waits for its first reply and archives it
 * (`runSmoke`): the one check that a Session starts and answers.
 */
export const runDoctor = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const smoke = readSmokeRequest(tokens);
    const checks = yield* readChecks(context, smoke);
    const ok = checks.every((check) => check.ok);
    const result: CliDoctorResult = {
      checks: checks.map((check) => ({
        ...check,
        scope: check.code === "cli" ? "machine" : "node",
      })),
      command: "doctor",
      ...(context.node === undefined || context.node === LOCAL_NODE
        ? {}
        : { node: context.node }),
      ok,
      version: context.version,
    };
    const folders = yield* readFolders(context);
    writeSuccess(
      result,
      { ...context, ok },
      (value) => `${formatDoctor(value)}${folders}`,
    );
    return ok ? 0 : EXIT_FAILED;
  });
