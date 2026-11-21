import { isDeepStrictEqual } from "node:util";

import {
  MAX_PROJECT_CONTEXT_NOTE_BODY_BYTES,
  MAX_TURN_INPUT_BYTES,
  type ProtocolError,
  type Session,
  type SessionCreationOutcome,
  type SessionCreationPlan,
} from "@maiaos/sdk";
import { Data, Effect } from "effect";

import {
  decodeJsonText,
  exitCodeOf,
  fields,
  labelCells,
  reportError,
  writeSuccess,
} from "../../command-line/emit/index.js";
import {
  CliArgumentError,
  LOCAL_NODE,
  parseOptions,
  requirePositionals,
} from "../../command-line/input/index.js";
import {
  readTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
  type TwoPhaseMode,
} from "../../command-line/two-phase/index.js";
import {
  type CliMutationRecovery,
  type CliNodeResult,
  commandIdentifier,
} from "../../local-node/index.js";
import { batchError, reportItem, withCommandId } from "../creation/index.js";

import type {
  MoveContext,
  MoveDependencies,
  MoveEffect,
  MoveServices,
} from "./context.js";

type Scope = { readonly projectId: string } | { readonly workspaceId: string };

type Request = {
  readonly commandId?: string;
  readonly expectedRevision?: string;
  readonly from: "option" | "stdin" | "turn";
  readonly mode: TwoPhaseMode;
  readonly noStart: boolean;
  readonly scope: Scope;
  readonly sessionId: string;
  readonly summary?: string;
  readonly toNode: string;
};

/** The Node holding the Session, the Node receiving it, and what the person asked. */
type Route = {
  readonly context: MoveContext;
  readonly request: Request;
  readonly sourceNode: string;
  readonly target: MoveDependencies;
};

/** A settled Session, the summary it carries over, and the target Node's plan and Project. */
type Move = Route & {
  readonly plan: SessionCreationPlan;
  readonly projectId: string;
  readonly session: Session;
  readonly summary: string;
};

type Source = Pick<Move, "session" | "summary">;

/** Where a move stands: what the target holds, whether the archive ran, why it stopped. */
type Done = {
  readonly archived: boolean;
  readonly commandId: string;
  readonly error?: ProtocolError;
  readonly recovery?: CliMutationRecovery;
  readonly revision?: string;
  readonly seedNoteId?: string;
  readonly sessionId?: string;
};

/** A step the Node refused: nothing after it runs. */
class Stopped extends Data.TaggedError("MoveStopped")<{
  readonly error: ProtocolError;
  readonly recovery?: CliMutationRecovery;
}> {}

type Create = (
  move: Move,
  commandId: string,
) => Effect.Effect<Done, CliArgumentError | Stopped, MoveServices>;

const utf8 = new TextEncoder();

/** Leaves room for the longest step suffix, `.archive`. */
const MAX_COMMAND_ID_LENGTH = 120;

/** Settled or idle: no turn is in flight, starting, stopping or waiting on a person. */
const MOVABLE_STATES: ReadonlySet<Session["state"]> = new Set([
  "failed",
  "idle",
  "interrupted",
  "running",
  "stopped",
]);

const IN_FLIGHT_TURNS: ReadonlySet<string | undefined> = new Set([
  "dispatching",
  "queued",
  "running",
]);

const NO_SUMMARY =
  "The Session has no final text to carry over; pass '--summary' or '--summary-stdin'.";

const ok = <TValue>(value: TValue) => ({ ok: true as const, value });

/** A refusal before any write: nothing needs undoing. */
const refuse = (message: string): Stopped =>
  new Stopped({
    error: { code: "session_move_refused", message, retryable: false },
  });

/** A Node answer as an Effect that fails with the Node's refusal. */
const need = <TValue, TServices>(
  effect: Effect.Effect<CliNodeResult<TValue>, never, TServices>,
) =>
  Effect.flatMap(effect, (result) =>
    result.ok ? Effect.succeed(result.value) : Effect.fail(new Stopped(result)),
  );

/** A stop after some writes still reports what those writes made. */
const stopped =
  (done: Done) =>
  ({ error, recovery }: Stopped) =>
    Effect.succeed<Done>({ ...done, error, recovery });

const readTarget = (options: ReadonlyMap<string, string>) => {
  const projectId = options.get("--project");
  const workspaceId = options.get("--workspace");
  const toNode = options.get("--to-node");
  if (toNode === undefined)
    throw new CliArgumentError("Option '--to-node' names the target Node.");
  if (projectId !== undefined && workspaceId === undefined)
    return { scope: { projectId }, toNode };
  if (workspaceId !== undefined && projectId === undefined)
    return { scope: { workspaceId }, toNode };
  throw new CliArgumentError(
    "Name the target with one of '--project' or '--workspace', an ID on the target Node.",
  );
};

const readSummary = (
  options: ReadonlyMap<string, string>,
  flags: ReadonlySet<string>,
) => {
  const summary = options.get("--summary");
  const stdin = flags.has("--summary-stdin");
  if (summary !== undefined && stdin)
    throw new CliArgumentError("Use one of '--summary' or '--summary-stdin'.");
  if (summary !== undefined) return { from: "option" as const, summary };
  return { from: stdin ? ("stdin" as const) : ("turn" as const) };
};

const OPTIONS = new Set([
  "--command-id",
  "--expected-revision",
  "--project",
  "--summary",
  "--to-node",
  "--workspace",
]);

const FLAGS = new Set([...TWO_PHASE_FLAGS, "--no-start", "--summary-stdin"]);

/** `session move <session-id> --to-node <name> (--project | --workspace) …`. */
const readRequest = (
  tokens: readonly string[],
  context: MoveContext,
): Request => {
  const { flags, options, positionals } = parseOptions(tokens, OPTIONS, FLAGS);
  requirePositionals(positionals, 1);
  const commandId = options.get("--command-id");
  if ((commandId?.length ?? 0) > MAX_COMMAND_ID_LENGTH)
    throw new CliArgumentError(
      `Option '--command-id' takes at most ${String(MAX_COMMAND_ID_LENGTH)} characters; each step adds a suffix.`,
    );
  const mode = readTwoPhaseMode(flags, context);
  if (mode === "confirm-stdin" && flags.has("--summary-stdin"))
    throw new CliArgumentError(
      "Use one of '--summary-stdin' or '--confirm-stdin'; each reads standard input.",
    );
  return {
    ...readSummary(options, flags),
    ...readTarget(options),
    commandId,
    expectedRevision: options.get("--expected-revision"),
    mode,
    noStart: flags.has("--no-start"),
    sessionId: positionals[0] ?? "",
  };
};

const labelsOf = (
  sourceNode: string,
  sessionId: string,
  noteId?: string,
): Readonly<Record<string, string>> =>
  Object.fromEntries<string>([
    ["moved-from-node", sourceNode],
    ["moved-from-session", sessionId],
    ...(noteId === undefined ? [] : [["moved-seed-note", noteId] as const]),
  ]);

/** The new Session's first message or, with `--no-start`, its Project context note. */
const seedOf = (sourceNode: string, { session, summary }: Source): string =>
  `Moved from Maia Node ${sourceNode}, Session ${session.id}.\n\n${summary}`;

/** The summary piped to `--summary-stdin`, within one turn's input bound. */
const readSummaryStdin = ({ io }: MoveContext) => {
  if (io.stdin === undefined)
    return Effect.fail(new CliArgumentError("Standard input is unavailable."));
  return io.stdin({
    label: "Session summary",
    maxBytes: MAX_TURN_INPUT_BYTES,
    maxChunks: 1024,
  });
};

const summaryOf = (request: Request, session: Session, route: Route) => {
  const { context } = route;
  const { latestTurnId } = session;
  if (request.summary !== undefined) return Effect.succeed(request.summary);
  if (request.from === "stdin") return readSummaryStdin(context);
  if (latestTurnId === undefined) return Effect.fail(refuse(NO_SUMMARY));
  return Effect.flatMap(
    need(context.dependencies.showTurn(latestTurnId)),
    ({ turn }) =>
      turn.state === "completed"
        ? Effect.succeed(turn.responseText)
        : Effect.fail(refuse(NO_SUMMARY)),
  );
};

/** Why a Session cannot move yet, or nothing when it can. */
const unsettled = ({ id, latestTurnState, state, worktree }: Session) => {
  if (!MOVABLE_STATES.has(state))
    return `Session ${id} is ${state}; move it once it settles.`;
  if (worktree !== undefined && worktree.state !== "active")
    return `Session ${id} is archived; it has already moved or ended.`;
  return IN_FLIGHT_TURNS.has(latestTurnState)
    ? `Session ${id} has a turn in flight or queued; wait for it or interrupt it first.`
    : undefined;
};

/** The Node's own refusal of an archive at another revision, raised before any write. */
const staleRevision = (
  { id, revision }: Session,
  expected: string | undefined,
): Stopped | undefined =>
  expected === undefined || expected === revision
    ? undefined
    : new Stopped({
        error: {
          code: "storage_conflict",
          message: `Session ${id} is at revision ${revision}, not ${expected}; preview the move again.`,
          retryable: true,
        },
      });

/** Whether an earlier run of this command ID already archived the Session. */
const archivedBefore = (commandId: string, route: Route, sessionId: string) =>
  Effect.flatMap(route.context.dependencies.getReceipt(commandId), (found) => {
    if (found.ok) {
      const { method, target } = found.value.receipt;
      return Effect.succeed(
        method === "session.archive" && target.id === sessionId,
      );
    }
    return found.error.code === "resource_not_found"
      ? Effect.succeed(false)
      : Effect.fail(new Stopped(found));
  });

/** The command ID of a move's archive step. */
const archiveCommandId = (commandId: string) => `${commandId}.archive`;

/** Whether this is a retry whose own archive step committed: the move is finishing, not repeating. */
const finishing = (route: Route, sessionId: string) =>
  route.request.commandId === undefined
    ? Effect.succeed(false)
    : archivedBefore(
        archiveCommandId(route.request.commandId),
        route,
        sessionId,
      );

/**
 * Reads the source Session and its summary, and refuses a Session that has
 * not settled or a seed that would not fit its note: both before any write.
 * A move finishing is not refused for the archive it already made.
 */
const readSource = (route: Route) =>
  Effect.gen(function* () {
    const { context, request, sourceNode } = route;
    const { session } = yield* need(
      context.dependencies.showSession(request.sessionId),
    );
    const blocked = unsettled(session);
    const refusal =
      blocked === undefined
        ? staleRevision(session, request.expectedRevision)
        : refuse(blocked);
    if (refusal !== undefined && !(yield* finishing(route, session.id)))
      return yield* refusal;
    const summary = (yield* summaryOf(request, session, route)).trim();
    if (summary === "") return yield* refuse(NO_SUMMARY);
    const { byteLength } = utf8.encode(
      seedOf(sourceNode, { session, summary }),
    );
    if (request.noStart && byteLength > MAX_PROJECT_CONTEXT_NOTE_BODY_BYTES)
      return yield* refuse(
        `The seed is ${String(byteLength)} bytes; a Project context note holds ${String(MAX_PROJECT_CONTEXT_NOTE_BODY_BYTES)}. Pass a shorter '--summary'.`,
      );
    return { session, summary };
  });

/** The Project a note goes to: the named one, or the named Workspace's, which must exist. */
const projectOf = ({ request: { scope }, target }: Route) =>
  "projectId" in scope
    ? Effect.succeed(scope.projectId)
    : Effect.map(
        need(target.showWorkspace(scope.workspaceId)),
        ({ workspace }) => workspace.projectId,
      );

/** The one Session the target Node would create, from reads alone. */
const planOf = (route: Route, source: Source) =>
  Effect.gen(function* () {
    const { request, sourceNode, target } = route;
    const { executor, id } = source.session;
    if (target.planSessions === undefined)
      return yield* new CliArgumentError("Session creation is unavailable.");
    const plan = yield* need(
      target.planSessions({
        ...request.scope,
        session: {
          ...(executor === undefined ? {} : { executor: executor.kind }),
          labels: labelsOf(sourceNode, id),
        },
        split: "whole",
        text: seedOf(sourceNode, source),
      }),
    );
    if (plan.refusals.length > 0 || plan.items.length !== 1)
      return yield* refuse(
        "The summary does not fit one first message; pass a shorter '--summary'.",
      );
    return plan;
  });

const readMove = (
  route: Route,
): Effect.Effect<Move, CliArgumentError | Stopped, MoveServices> =>
  Effect.gen(function* () {
    const source = yield* readSource(route);
    const projectId = yield* projectOf(route);
    const plan = yield* planOf(route, source);
    return { ...route, ...source, plan, projectId };
  });

/** Why the new Session stopped before it held the seed, from the batch's own outcome. */
const outcomeFailure = (
  plan: SessionCreationPlan,
  outcome?: SessionCreationOutcome,
): Partial<Done> => {
  const item = outcome === undefined ? undefined : reportItem(plan, outcome);
  return {
    error: (item === undefined ? undefined : batchError([item])) ?? {
      code: "incomplete",
      message: `The new Session stopped at ${outcome?.stage ?? "an unknown step"}.`,
      retryable: true,
    },
    recovery: item?.recovery,
    sessionId: item?.sessionId,
  };
};

/** Creates the Session on the target Node and sends it the seed as its first turn. */
const createStarted = ({ plan, target }: Move, commandId: string) =>
  Effect.gen(function* () {
    if (target.runSessions === undefined)
      return yield* new CliArgumentError("Session creation is unavailable.");
    const [outcome] = yield* need(
      target.runSessions(withCommandId(plan, commandId)),
    );
    const first: Done = { archived: false, commandId };
    if (outcome?.stage === "sent" && outcome.sessionId !== undefined)
      return { ...first, sessionId: outcome.sessionId };
    return { ...first, ...outcomeFailure(plan, outcome) };
  });

/**
 * Stores the seed as a Project context note, then creates the Session with
 * no turn and no start. The note's ID rides on the Session as a label.
 */
const createSeeded = (move: Move, commandId: string) => {
  const { plan, projectId, session, sourceNode, target } = move;
  return Effect.gen(function* () {
    const { note } = yield* need(
      target.recordProjectContext({
        body: seedOf(sourceNode, move),
        commandId: `${commandId}.seed`,
        projectId,
      }),
    );
    const seeded: Done = { archived: false, commandId, seedNoteId: note.id };
    return yield* need(
      target.createSession({
        commandId,
        executor: session.executor?.kind,
        labels: labelsOf(sourceNode, session.id, note.id),
        workspaceId: plan.workspaceId,
      }),
    ).pipe(
      Effect.map(({ session: created }): Done => ({
        ...seeded,
        revision: created.revision,
        sessionId: created.id,
      })),
      Effect.catchTag("MoveStopped", stopped(seeded)),
    );
  });
};

/**
 * Archives the source once the new Session holds its summary. The Node stops
 * a running Session as part of the archive. A retry asks the receipt first,
 * as the archive's own digest changes with the Session's revision.
 */
const archiveSource = (move: Move, done: Done, movedId: string) => {
  const { context, request, session } = move;
  const { archiveSession } = context.dependencies;
  const commandId = archiveCommandId(done.commandId);
  return Effect.gen(function* () {
    if (yield* archivedBefore(commandId, move, session.id))
      return { ...done, archived: true };
    if (archiveSession === undefined)
      return yield* refuse("Archiving a Session is unavailable.");
    yield* need(
      archiveSession({
        commandId,
        expectedRevision: session.revision,
        sessionId: session.id,
        summary: `Moved to ${request.toNode}:${movedId}`,
      }),
    );
    return { ...done, archived: true };
  });
};

/** Creates the new Session on the target Node, then archives the source. The move deletes and rolls back nothing. */
const applyMove = (
  move: Move,
): Effect.Effect<Done, CliArgumentError, MoveServices> =>
  Effect.gen(function* () {
    const commandId = yield* commandIdentifier(move.request.commandId);
    const first: Done = { archived: false, commandId };
    const create: Create = move.request.noStart ? createSeeded : createStarted;
    const created = yield* create(move, commandId).pipe(
      Effect.catchTag("MoveStopped", stopped(first)),
    );
    const { error, sessionId } = created;
    if (error !== undefined || sessionId === undefined) return created;
    return yield* archiveSource(move, created, sessionId).pipe(
      Effect.catchTag("MoveStopped", stopped(created)),
    );
  });

const previewOf = (move: Move) => {
  const { plan, projectId, request, session, sourceNode, summary } = move;
  const { from, noStart, toNode } = request;
  return {
    labels: labelsOf(sourceNode, session.id),
    source: {
      node: sourceNode,
      revision: session.revision,
      sessionId: session.id,
    },
    started: !noStart,
    steps: [
      noStart
        ? `Record the seed as a context note on Project ${projectId} and create a Session on ${toNode} that starts nothing.`
        : `Create a Session on ${toNode} and send it the summary.`,
      `Stop and archive ${session.id} on ${sourceNode} with the summary "Moved to ${toNode}:<new Session>".`,
    ],
    summary: { bytes: utf8.encode(summary).byteLength, from },
    target: { node: toNode, projectId, workspaceId: plan.workspaceId },
  };
};

/** The commands that send the seed as the new Session's first turn, in order. */
const laterCommands = (node: string, done: Done): string[] | undefined => {
  const { archived, revision, seedNoteId, sessionId } = done;
  if (!archived || revision === undefined || seedNoteId === undefined)
    return undefined;
  const maia = node === LOCAL_NODE ? "maia" : `maia --node ${node}`;
  return [
    `${maia} session start ${String(sessionId)} --expected-revision ${revision} --wait`,
    `${maia} --json project context show ${seedNoteId} | jq -r .result.result.note.body | ${maia} session turn send --session ${String(sessionId)} --prompt-stdin --expected-revision <revision> --wait`,
  ];
};

const resultOf = (move: Move, done: Done) => {
  const { request, session, sourceNode } = move;
  const { archived, recovery, revision, seedNoteId, sessionId } = done;
  return {
    archived,
    next: laterCommands(request.toNode, done),
    recovery,
    seedNoteId,
    source: { node: sourceNode, sessionId: session.id },
    started: !request.noStart,
    target: { node: request.toNode, revision, sessionId },
  };
};

const formatPreview = ({
  labels,
  source,
  steps,
  summary,
  target,
}: ReturnType<typeof previewOf>): string =>
  `${fields([
    ["move", `${source.sessionId} on ${source.node} to ${target.node}`],
    ["revision", source.revision],
    ["project", target.projectId],
    ["workspace", target.workspaceId],
    ["summary", `${String(summary.bytes)} bytes (${summary.from})`],
    ["labels", labelCells(labels)],
  ])}${steps.map((step, index) => `${String(index + 1)}. ${step}`).join("\n")}\n`;

const formatResult = (
  { next, seedNoteId, source, started, target }: ReturnType<typeof resultOf>,
  error?: ProtocolError,
): string => {
  const { node, sessionId } = target;
  if (error !== undefined)
    return `${
      sessionId === undefined
        ? `No Session was created on ${node}; the source is unchanged`
        : `Created ${sessionId} on ${node}, but the source ${source.sessionId} is not archived`
    }: ${error.message}\n`;
  const moved = `Moved ${source.sessionId} on ${source.node} to ${String(sessionId)} on ${node}${started ? "" : " without a first turn"}; the source is archived.\n`;
  if (next === undefined) return moved;
  return `${moved}${fields([["seed note", seedNoteId]])}To send it as the first turn, run:\n${next.map((command) => `  ${command}\n`).join("")}The second takes the revision the first prints.\n`;
};

const writeOutcome =
  (move: Move) =>
  (response: CliNodeResult<Done>): number => {
    const { context, request } = move;
    if (!response.ok) return reportError(response.error, context);
    const { commandId, error } = response.value;
    const retry =
      request.commandId === undefined
        ? `Run the command again with '--command-id ${commandId}' to finish.`
        : "Run the same command again to finish.";
    const failure = error && { ...error, message: `${error.message} ${retry}` };
    writeSuccess(
      { command: "session.move", result: resultOf(move, response.value) },
      failure === undefined
        ? context
        : { ...context, error: failure, ok: false },
      (output) => formatResult(output.result, failure),
    );
    return failure === undefined ? 0 : exitCodeOf(failure);
  };

const writePreview =
  (context: MoveContext) =>
  (response: CliNodeResult<ReturnType<typeof previewOf>>): number => {
    if (!response.ok) return reportError(response.error, context);
    writeSuccess(
      { command: "session.move.preview", result: response.value },
      context,
      (output) => formatPreview(output.result),
    );
    return 0;
  };

const STALE_PREVIEW =
  "The piped preview is not this move's preview now; pipe the output of the same command with '--json --dry-run'.";

/** The move's preview as a pipe reads it back, so both sides compare as JSON. */
const asPiped = (preview: unknown) =>
  decodeJsonText(
    JSON.stringify(preview),
    () => new CliArgumentError(STALE_PREVIEW),
  );

/**
 * Reads both Nodes, then previews and, once confirmed, creates the new
 * Session and archives the source. Every read precedes the first write, so a
 * refusal leaves both Nodes as they were.
 */
const moveSession = (route: Route): MoveEffect => {
  const { context, request } = route;
  return Effect.gen(function* () {
    const move = yield* readMove(route);
    const preview = previewOf(move);
    return yield* runTwoPhase({
      // A piped preview must match the preview the Nodes give now, or nothing applies.
      confirm: (confirming) =>
        Effect.flatMap(asPiped(preview), (current) =>
          isDeepStrictEqual(confirming, current)
            ? Effect.map(applyMove(move), ok)
            : Effect.fail(new CliArgumentError(STALE_PREVIEW)),
        ),
      context,
      mode: request.mode,
      preview: () => Effect.succeed(ok(preview)),
      prompt: { describe: formatPreview, question: "Move this Session?" },
      writeConfirm: writeOutcome(move),
      writePreview: writePreview(context),
    });
  }).pipe(
    Effect.catchTag("MoveStopped", ({ error }) =>
      Effect.sync(() => reportError(error, context)),
    ),
  );
};

/**
 * `maia session move <session-id> --to-node <name> (--project | --workspace)`:
 * starts a new Session on another Node from the last summary and archives
 * this one. The new Session is a fresh start, not a transfer of its history.
 */
export const runSessionMove = (
  tokens: readonly string[],
  context: MoveContext,
): MoveEffect => {
  const request = readRequest(tokens, context);
  const sourceNode = context.node ?? LOCAL_NODE;
  if (request.toNode === sourceNode)
    throw new CliArgumentError(
      "The target is the Session's own Node; name another Node with '--to-node'.",
    );
  if (context.bindNode === undefined)
    throw new CliArgumentError(
      "Moving a Session to another Node is unavailable here.",
    );
  return moveSession({
    context,
    request,
    sourceNode,
    target: context.bindNode(request.toNode),
  });
};
