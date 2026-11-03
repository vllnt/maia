import {
  MAX_SESSION_CREATION_TASKS,
  MAX_TURN_INPUT_BYTES,
  type ProtocolError,
  type SessionCreationInput,
  type SessionCreationOutcome,
  type SessionCreationPlan,
  type SessionCreationRefusal,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  reportError,
  writeSuccess,
} from "../command-line/index.js";

import type { CreateSessionInput } from "./client.js";
import { type CliSessionTaskItem, formatSessionTasks } from "./output/index.js";
import { readTaskFile } from "./task-file.js";

/** Exit categories of a batch that ran: an item unknown, or one refused. */
const EXIT_OUTCOME_UNKNOWN = 76;
const EXIT_REFUSED = 70;

export type SessionTaskSource =
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "message"; readonly text: string }
  | { readonly kind: "stdin" };

export type SessionTasksRequest = {
  /** Names the one Session: its create, start and send reuse it on retry. */
  readonly commandId?: string;
  readonly projectId?: string;
  readonly selection: Omit<CreateSessionInput, "workspaceId">;
  readonly source: SessionTaskSource;
  readonly workspaceId?: string;
};

const readText = (
  source: SessionTaskSource,
  context: CommandContext,
): Effect.Effect<string, CliArgumentError> => {
  if (source.kind === "message") return Effect.succeed(source.text);
  if (source.kind === "file") return readTaskFile(source.path);
  if (context.io.stdin === undefined)
    return Effect.fail(new CliArgumentError("Standard input is unavailable."));
  return context.io.stdin({
    label: "Session task",
    maxBytes: MAX_TURN_INPUT_BYTES,
    maxChunks: 1024,
  });
};

const refusalMessage = (refusal: SessionCreationRefusal): string =>
  refusal.reason === "too_long"
    ? `Task line ${String(refusal.line)} exceeds ${String(MAX_TURN_INPUT_BYTES)} bytes.`
    : `A batch holds at most ${String(MAX_SESSION_CREATION_TASKS)} tasks; line ${String(refusal.line)} is beyond it.`;

/** Where a Session starts and whether it runs as the Node's user (D-198). */
const toStartFields = ({
  cwd,
  hostAuthority,
  permission,
}: SessionTasksRequest["selection"]): Pick<
  SessionCreationInput["session"],
  "cwd" | "hostAuthority" | "permission"
> => ({
  ...(cwd === undefined ? {} : { cwd }),
  ...(hostAuthority === undefined ? {} : { hostAuthority }),
  ...(permission === undefined ? {} : { permission }),
});

/** What every Session of the batch takes: the selection without the batch's own fields. */
const toTemplate = (
  selection: SessionTasksRequest["selection"],
): SessionCreationInput["session"] => {
  const {
    agentId,
    baseRef,
    connectionId,
    effort,
    executor,
    labels,
    model,
    role,
    title,
  } = selection;
  return {
    ...(agentId === undefined ? {} : { agentId }),
    ...(connectionId === undefined ? {} : { connectionId }),
    ...toStartFields(selection),
    ...(effort === undefined ? {} : { effort }),
    ...(executor === undefined ? {} : { executor }),
    ...(labels === undefined ? {} : { labels }),
    ...(model === undefined ? {} : { model }),
    ...(role === undefined ? {} : { role }),
    ...(title === undefined ? {} : { title }),
    ...(baseRef === undefined ? {} : { worktree: { baseRef } }),
  };
};

const toInput = (
  request: SessionTasksRequest,
  text: string,
): SessionCreationInput => {
  const { projectId, selection, source, workspaceId } = request;
  return {
    ...(projectId === undefined ? {} : { projectId }),
    session: toTemplate(selection),
    split: source.kind === "file" ? "lines" : "whole",
    text,
    ...(workspaceId === undefined ? {} : { workspaceId }),
  };
};

const reportItem = (
  plan: SessionCreationPlan,
  outcome: SessionCreationOutcome,
): CliSessionTaskItem => {
  const commandId =
    outcome.stage === "unknown" ? outcome.error?.commandId : undefined;
  const { error, index, receipts, sessionId, stage, turnId } = outcome;
  return {
    ...(error === undefined ? {} : { error }),
    line: plan.items[index]?.line ?? 0,
    receipts,
    ...(commandId === undefined ? {} : { recovery: { commandId } }),
    ...(sessionId === undefined ? {} : { sessionId }),
    stage,
    ...(turnId === undefined ? {} : { turnId }),
  };
};

/** The longest command ID that still leaves room for its `.start` and `.send` steps. */
const MAX_TASK_COMMAND_ID_LENGTH = 122;

/** One task's steps take the caller's command ID, so a retry replays them. */
const withCommandId = (
  plan: SessionCreationPlan,
  commandId: string | undefined,
): SessionCreationPlan => {
  if (commandId === undefined) return plan;
  if (plan.items.length !== 1)
    throw new CliArgumentError(
      "Option '--command-id' names one Session; the input holds several tasks.",
    );
  if (commandId.length > MAX_TASK_COMMAND_ID_LENGTH)
    throw new CliArgumentError(
      `Option '--command-id' takes at most ${String(MAX_TASK_COMMAND_ID_LENGTH)} characters with a first message.`,
    );
  return {
    ...plan,
    items: plan.items.map((item) => ({
      ...item,
      commands: {
        create: commandId,
        send: `${commandId}.send`,
        start: `${commandId}.start`,
      },
    })),
  };
};

const exitCode = (items: readonly CliSessionTaskItem[]): number => {
  if (items.some((item) => item.stage === "unknown"))
    return EXIT_OUTCOME_UNKNOWN;
  return items.every(
    (item) => item.stage === "sent" || item.stage === "started",
  )
    ? 0
    : EXIT_REFUSED;
};

/**
 * The first failed item as the batch's error: why its Session failed when
 * the Node said, else why the Node refused the step, else its code.
 */
const batchError = (
  items: readonly CliSessionTaskItem[],
): ProtocolError | undefined => {
  const failed = items.find((item) => item.error !== undefined);
  if (failed?.error === undefined) return undefined;
  const { code, failure, kind, message, operationId, retryable } = failed.error;
  return {
    code: failure?.code ?? code ?? kind,
    message:
      failure?.message ??
      message ??
      `Line ${String(failed.line)} stopped at ${operationId}: ${code ?? kind}.`,
    retryable,
  };
};

/** Writes every item; the batch is `ok` when no item failed or is unknown. */
const writeBatch = (
  plan: SessionCreationPlan,
  outcomes: readonly SessionCreationOutcome[],
  context: CommandContext,
): number => {
  const items = outcomes.map((outcome) => reportItem(plan, outcome));
  const code = exitCode(items);
  const error = batchError(items);
  writeSuccess(
    {
      command: "session.create.tasks",
      result: { items, workspaceId: plan.workspaceId },
    },
    { ...context, ...(error === undefined ? {} : { error }), ok: code === 0 },
    ({ result }) => formatSessionTasks(result),
  );
  return code;
};

/**
 * Creates, starts and sends the first turn of one Session per task through
 * the SDK. A batch with a refused line sends nothing; once it runs, every
 * item reports its own stage and the exit code names the worst one.
 */
export const runSessionTasks = (
  request: SessionTasksRequest,
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { planSessions, runSessions } = context.dependencies;
    if (planSessions === undefined || runSessions === undefined)
      return yield* new CliArgumentError("Session tasks are unavailable.");
    const text = yield* readText(request.source, context);
    if (text.trim() === "")
      return yield* new CliArgumentError("The task text is empty.");
    const planned = yield* planSessions(toInput(request, text));
    if (!planned.ok) return reportError(planned.error, context);
    const plan = withCommandId(planned.value, request.commandId);
    const [refusal] = plan.refusals;
    if (refusal !== undefined)
      return yield* new CliArgumentError(refusalMessage(refusal));
    const ran = yield* runSessions(plan);
    if (!ran.ok) return reportError(ran.error, context);
    return writeBatch(plan, ran.value, context);
  });
