import { createHash } from "node:crypto";

import {
  MAX_PROJECT_CONTEXT_NOTE_BODY_BYTES,
  MAX_TURN_INPUT_BYTES,
  type Session,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  parseOptions,
  requirePositionals,
} from "../../command-line/input/index.js";
import {
  readTwoPhaseMode,
  TWO_PHASE_FLAGS,
} from "../../command-line/two-phase/index.js";

import type { MoveContext, MoveServices } from "./context.js";
import {
  type Intent,
  labelsOf,
  type Move,
  need,
  NO_SUMMARY,
  refuse,
  type Request,
  type Route,
  seedOf,
  type Source,
  Stopped,
  utf8,
} from "./model.js";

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
export const readRequest = (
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
export const archivedBefore = (
  commandId: string,
  route: Route,
  sessionId: string,
) =>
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
export const archiveCommandId = (commandId: string) => `${commandId}.archive`;

/** Whether this is a retry whose own archive step committed: the move is finishing, not repeating. */
const finishing = (route: Route, sessionId: string) =>
  archivedBefore(archiveCommandId(route.commandId), route, sessionId);

/**
 * The person's command ID, else one that every run of this same move
 * derives: a run the process dies in prints nothing, so a plain retry has to
 * find the new Session by the ID alone.
 */
export const moveCommandId = ({ request, sourceNode }: Intent) => {
  if (request.commandId !== undefined) return Effect.succeed(request.commandId);
  const { noStart, scope, sessionId, toNode } = request;
  const identity = JSON.stringify([
    sourceNode,
    sessionId,
    toNode,
    scope,
    noStart,
  ]);
  return Effect.succeed(
    `move-${createHash("sha256").update(identity).digest("hex").slice(0, 32)}`,
  );
};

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

/**
 * Refuses `--no-start` toward a Node this client paired with, before it
 * reads either Node: the seed note it keeps on the target Project is a write
 * no pairing role may make, and the default move needs none.
 */
const refusePairedSeed = ({ context, request }: Route) =>
  Effect.gen(function* () {
    const { listPairedNodes } = context.dependencies;
    if (!request.noStart || listPairedNodes === undefined) return;
    const paired = yield* need(listPairedNodes());
    if (paired.some(({ name }) => name === request.toNode))
      return yield* refuse(
        `Node ${request.toNode} is paired with this client, and a paired client cannot record the seed note '--no-start' keeps on its Project. Move without '--no-start': the new Session starts there and gets the summary as its first turn.`,
      );
  });

export const readMove = (
  route: Route,
): Effect.Effect<Move, CliArgumentError | Stopped, MoveServices> =>
  Effect.gen(function* () {
    yield* refusePairedSeed(route);
    const source = yield* readSource(route);
    const projectId = yield* projectOf(route);
    const plan = yield* planOf(route, source);
    return { ...route, ...source, plan, projectId };
  });
