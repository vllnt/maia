import {
  MAX_SESSION_CREATION_TASKS,
  MAX_TURN_INPUT_BYTES,
  type ProtocolError,
  SESSION_DEFAULT_STALE_ERROR_CODE,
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
  exitCodeOf,
  reportError,
  writeSuccess,
} from "../../../command-line/index.js";
import type { CreateSessionInput } from "../../client/index.js";
import {
  batchError,
  type CliSessionTaskItem,
  reportItem,
  toWorktreeRequest,
  withCommandId,
} from "../../creation/index.js";
import { formatSessionTasks } from "../../output/index.js";

import { readTaskFile } from "./task-file.js";

/** A batch that ran with an item unknown; a failed one exits as its error. */
const EXIT_OUTCOME_UNKNOWN = 76;
const EXIT_REFUSED = 70;

export type SessionTaskSource =
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "message"; readonly text: string }
  | { readonly kind: "stdin" };

export type SessionTasksRequest = {
  /** Names the one Session: its create, start and send reuse it on retry. */
  readonly commandId?: string;
  /** Takes the Node's default selection when the request names none (UXF-8-r1). */
  readonly defaults?: true;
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

/** Where a Session starts, whether it runs as the Node's user (D-198) and whether its children's ended turns wake it (SELF-3). */
const toStartFields = ({
  cwd,
  hostAuthority,
  permission,
  wakeOnChildSettle,
}: SessionTasksRequest["selection"]): Pick<
  SessionCreationInput["session"],
  "cwd" | "hostAuthority" | "permission" | "wakeOnChildSettle"
> => ({
  ...(cwd === undefined ? {} : { cwd }),
  ...(hostAuthority === undefined ? {} : { hostAuthority }),
  ...(permission === undefined ? {} : { permission }),
  ...(wakeOnChildSettle === undefined ? {} : { wakeOnChildSettle }),
});

/** The tool groups and MCP servers every Session of the batch starts with. */
const toToolSet = ({
  mcpServers,
  tools,
}: SessionTasksRequest["selection"]): Pick<
  SessionCreationInput["session"],
  "mcpServers" | "tools"
> => ({
  ...(mcpServers === undefined ? {} : { mcpServers }),
  ...(tools === undefined ? {} : { tools }),
});

/** What every Session of the batch takes: the selection without the batch's own fields. */
const toTemplate = (
  selection: SessionTasksRequest["selection"],
): SessionCreationInput["session"] => {
  const {
    agentId,
    connectionId,
    effort,
    executor,
    goal,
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
    ...(goal === undefined ? {} : { goal }),
    ...(labels === undefined ? {} : { labels }),
    ...(model === undefined ? {} : { model }),
    ...(role === undefined ? {} : { role }),
    ...(title === undefined ? {} : { title }),
    ...toToolSet(selection),
    ...toWorktreeRequest(selection),
  };
};

const toInput = (
  request: SessionTasksRequest,
  text: string,
): SessionCreationInput => {
  const { defaults, projectId, selection, source, workspaceId } = request;
  return {
    ...(defaults === undefined ? {} : { defaults }),
    ...(projectId === undefined ? {} : { projectId }),
    session: toTemplate(selection),
    split: source.kind === "file" ? "lines" : "whole",
    text,
    ...(workspaceId === undefined ? {} : { workspaceId }),
  };
};

/**
 * The next step for a host-authority orchestrator the protocol refused: it
 * needs an `owner` label to hold the Project's manager slot (D-201), and
 * without `--role` it runs as a worker (D-480).
 */
export const hostAuthorityHint = (
  selection: SessionTasksRequest["selection"],
  error: ProtocolError | undefined,
): string | undefined =>
  error?.code === "invalid_request" &&
  selection.hostAuthority === true &&
  selection.role === "orchestrator" &&
  selection.labels?.owner === undefined
    ? "Add '--label owner=<name>' to make it the Project's manager, or drop '--role orchestrator' to run it as a worker."
    : undefined;

/** The next step for a stale default: name the harness or account this create runs on. */
export const defaultsHint = (error: ProtocolError): string | undefined =>
  error.code === SESSION_DEFAULT_STALE_ERROR_CODE
    ? "Name '--harness' or '--connection' to pick the account."
    : undefined;

/**
 * An unknown item exits 76; otherwise the batch's error exits as any command's
 * error does (`exitCodeOf`), so a full host or guard exits 75, and a failure
 * with no error 70.
 */
const exitCode = (
  items: readonly CliSessionTaskItem[],
  error: ProtocolError | undefined,
): number => {
  if (items.some((item) => item.stage === "unknown"))
    return EXIT_OUTCOME_UNKNOWN;
  if (items.every((item) => item.stage === "sent" || item.stage === "started"))
    return 0;
  return error === undefined ? EXIT_REFUSED : exitCodeOf(error);
};

/** A batch that ran: its plan, each item's outcome and the selection it asked for. */
type SessionBatch = {
  readonly outcomes: readonly SessionCreationOutcome[];
  readonly plan: SessionCreationPlan;
  readonly selection: SessionTasksRequest["selection"];
};

/** Writes every item; the batch is `ok` when no item failed or is unknown. */
const writeBatch = (
  { outcomes, plan, selection }: SessionBatch,
  context: CommandContext,
): number => {
  const items = outcomes.map((outcome) => reportItem(plan, outcome));
  const error = batchError(items);
  const code = exitCode(items, error);
  const hint = hostAuthorityHint(selection, error);
  writeSuccess(
    {
      command: "session.create.tasks",
      result: { items, workspaceId: plan.workspaceId },
    },
    {
      ...context,
      ...(error === undefined ? {} : { error }),
      ...(hint === undefined ? {} : { hint }),
      ok: code === 0,
    },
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
    if (!planned.ok) {
      const hint = defaultsHint(planned.error);
      return reportError(planned.error, {
        ...context,
        ...(hint === undefined ? {} : { hint }),
      });
    }
    const plan = withCommandId(planned.value, request.commandId);
    const [refusal] = plan.refusals;
    if (refusal !== undefined)
      return yield* new CliArgumentError(refusalMessage(refusal));
    const ran = yield* runSessions(plan);
    if (!ran.ok) return reportError(ran.error, context);
    return writeBatch(
      { outcomes: ran.value, plan, selection: request.selection },
      context,
    );
  });
