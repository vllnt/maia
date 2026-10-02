import {
  MAX_SESSION_CREATION_TASKS,
  MAX_TURN_INPUT_BYTES,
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
import type { CliSessionTaskItem } from "./output/index.js";
import { readTaskFile } from "./task-file.js";

/** Exit categories of a batch that ran: an item unknown, or one refused. */
const EXIT_OUTCOME_UNKNOWN = 76;
const EXIT_REFUSED = 70;

export type SessionTaskSource =
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "message"; readonly text: string }
  | { readonly kind: "stdin" };

export type SessionTasksRequest = {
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

const toInput = (
  request: SessionTasksRequest,
  text: string,
): SessionCreationInput => {
  const { baseRef, connectionId, executor, model, role } = request.selection;
  const { projectId, source, workspaceId } = request;
  return {
    ...(projectId === undefined ? {} : { projectId }),
    session: {
      ...(connectionId === undefined ? {} : { connectionId }),
      ...(executor === undefined ? {} : { executor }),
      ...(model === undefined ? {} : { model }),
      ...(role === undefined ? {} : { role }),
      ...(baseRef === undefined ? {} : { worktree: { baseRef } }),
    },
    split: source.kind === "file" ? "lines" : "whole",
    text,
    ...(workspaceId === undefined ? {} : { workspaceId }),
  };
};

const failedCommand = (outcome: SessionCreationOutcome): string | undefined => {
  switch (outcome.error?.operationId) {
    case "session.create":
      return outcome.sent.create?.commandId;
    case "session.start":
      return outcome.sent.start?.commandId;
    case "turn.send":
      return outcome.sent.send?.commandId;
    case "session.show":
    case undefined:
      return undefined;
  }
};

const reportItem = (
  plan: SessionCreationPlan,
  outcome: SessionCreationOutcome,
): CliSessionTaskItem => {
  const commandId =
    outcome.stage === "unknown" ? failedCommand(outcome) : undefined;
  const { error, index, sessionId, stage, turnId } = outcome;
  return {
    ...(error === undefined ? {} : { error }),
    line: plan.items[index]?.line ?? 0,
    ...(commandId === undefined ? {} : { recovery: { commandId } }),
    ...(sessionId === undefined ? {} : { sessionId }),
    stage,
    ...(turnId === undefined ? {} : { turnId }),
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
    const plan = planned.value;
    const [refusal] = plan.refusals;
    if (refusal !== undefined)
      return yield* new CliArgumentError(refusalMessage(refusal));
    const ran = yield* runSessions(plan);
    if (!ran.ok) return reportError(ran.error, context);
    const items = ran.value.map((outcome) => reportItem(plan, outcome));
    writeSuccess(
      {
        command: "session.create.tasks",
        result: { items, workspaceId: plan.workspaceId },
      },
      context.json,
      context.io,
    );
    return exitCode(items);
  });
