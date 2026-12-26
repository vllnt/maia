import {
  type LocalNodeCallResult,
  MAX_SESSION_OBSERVE_IDS,
  MAX_SESSION_STALL_AFTER_SECONDS,
  mergeNodePages,
  MIN_SESSION_STALL_AFTER_SECONDS,
  type NodeAnswer,
  type SessionPlacementShowResult,
} from "@maiaos/sdk";
import { Clock, Effect } from "effect";

import {
  formatMerged,
  listEach,
  writeMerged,
} from "../../../address-space/index.js";
import {
  cell,
  CliArgumentError,
  type CliDependencies,
  type CommandContext,
  type CommandEffect,
  formatRows,
  LOCAL_NODE,
  parseOptions,
  readCursor,
  readDuration,
  reportError,
  requirePositionals,
  writeNodeResult,
  writeSuccess,
} from "../../../command-line/index.js";
import { runEditorOpen } from "../../../editor/index.js";
import { freshnessOf } from "../../../fleet/index.js";
import type { CliNodeEffect } from "../../../local-node/index.js";
import { writeSessionResult } from "../../output/index.js";
import { defaultsHint, readExecutorKind } from "../create/index.js";
import { requireSessionOption } from "../inbox/index.js";

const readSessionEventPageSize = (value: string | undefined): number => {
  if (value === undefined) return 20;
  if (!/^(?:[1-9]|[12]\d|3[0-2])$/u.test(value)) {
    throw new CliArgumentError(
      "Option '--limit' must be an integer from 1 to 32 for session events.",
    );
  }
  return Number(value);
};

/** One Node's placement and whether its host reading is still live (N1's reading states; a Node that gave none is `unknown`, never listed here). */
type Placed = SessionPlacementShowResult & {
  readonly reading: "live" | "stale";
};

const PLACEMENT_TABLE = {
  empty: "No Nodes answered.",
  headers: [
    "EXECUTOR",
    "READY",
    "LOGIN",
    "ACCOUNTS",
    "ACTIVE",
    "LOAD/CPU",
    "MEM FREE",
    "DISK FREE",
    "READING",
    "LIMIT",
    "REASON",
  ],
};

const percentCell = (value: number | undefined): string =>
  value === undefined ? "-" : `${value.toFixed(0)}%`;

const figure = (value: number): string => String(Math.round(value * 100) / 100);

/**
 * The limit that refuses, with its units: a host reading against its limit,
 * the active Sessions against theirs, else what is full or the code.
 */
const limitCell = (refusal: Placed["refusal"]): string => {
  if (refusal === undefined) return "-";
  const { code, measured, required, resource, saturation } = refusal;
  if (measured === undefined || required === undefined)
    return resource === undefined
      ? (saturation ?? code)
      : `${resource} unreadable`;
  if (resource === undefined)
    return `sessions ${figure(measured)}/${figure(required)}`;
  return resource === "cpu"
    ? `cpu ${figure(measured)} load/CPU, max ${figure(required)}`
    : `${resource} ${figure(measured)}% free, min ${figure(required)}%`;
};

const placementRow = ({
  capacity,
  executor,
  login,
  reading,
  ready,
  reason,
  refusal,
}: Placed): string =>
  [
    executor.id,
    ready ? "yes" : "no",
    login,
    String(executor.accounts),
    `${String(capacity.activeSessions)}/${String(capacity.maximumActiveSessions)}`,
    capacity.host?.loadPerCpu.toFixed(2) ?? "-",
    percentCell(capacity.host?.memoryAvailablePercent),
    percentCell(capacity.host?.diskFreePercent),
    reading,
    limitCell(refusal),
    cell(reason ?? "-"),
  ].join("\t");

/** What one Node says of taking a Session of the executor, its host reading dated by this client's clock. */
const readPlacement = (
  { showSessionPlacement }: CliDependencies,
  executor: string,
): CliNodeEffect<Placed> =>
  showSessionPlacement === undefined
    ? Effect.die(new Error("Session placement is unavailable."))
    : Effect.gen(function* () {
        const result = yield* showSessionPlacement({ executor });
        if (!result.ok) return result;
        const now = yield* Clock.currentTimeMillis;
        const { host } = result.value.capacity;
        return {
          ok: true as const,
          value: {
            ...result.value,
            reading:
              host === undefined ? "live" : freshnessOf(host.observedAt, now),
          },
        };
      });

/** Every Node's placement, a row per Node, and each Node that did not answer as `unknown` beside the rows. */
const writeMergedPlacements = (
  context: CommandContext,
  answers: readonly NodeAnswer<Placed>[],
): number => {
  const { items, nodes } = mergeNodePages(
    answers.map(({ node, result }) => ({
      node,
      result: result.ok
        ? { ok: true as const, value: { items: [result.value] } }
        : result,
    })),
  );
  return writeMerged(
    context,
    {
      command: "session.placement.show" as const,
      result: { items, method: "session.placement.show" as const, nodes },
    },
    ({ result }) => formatMerged(result, placementRow, PLACEMENT_TABLE),
  );
};

/**
 * `maia session placement show --harness <executor-id>`: what each Node says
 * of running a Session of that executor, so a person picks the Node with
 * `session create --node <name>`. It asks every Node, or the one `--node`
 * names, and writes nothing. Maia never places a Session itself, and a Node
 * that did not answer is `unknown`, never ready.
 */
export const runSessionPlacementShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const parsed = parseOptions(tokens, new Set(["--harness"]));
  requirePositionals(parsed.positionals, 0);
  const executor = readExecutorKind(parsed.options.get("--harness"));
  if (executor === undefined)
    throw new CliArgumentError("Option '--harness' is required.");
  return listEach<Placed>(context, {
    merged: (answers) => writeMergedPlacements(context, answers),
    paged: false,
    read: (dependencies) => readPlacement(dependencies, executor),
    sole: (result) =>
      writeNodeResult(result, context, {
        toResult: (value) => ({
          command: "session.placement.show" as const,
          result: value,
        }),
        toText: ({ result }) =>
          formatRows([result], placementRow, PLACEMENT_TABLE),
      }),
  });
};

/** The one scope the read names; the resolver fills it from the folder when the person names none. */
const defaultsScope = (
  projectId: string | undefined,
  workspaceId: string | undefined,
):
  | undefined
  | { readonly projectId: string }
  | { readonly workspaceId: string } => {
  if (projectId !== undefined)
    return workspaceId === undefined ? { projectId } : undefined;
  return workspaceId === undefined ? undefined : { workspaceId };
};

const describeDefaults = ({
  executor,
  projectId,
}: LocalNodeCallResult<"session.defaults.show">): string =>
  executor === undefined
    ? `${projectId}: no last-used harness yet; name one with '--harness' or '--connection'.`
    : [
        `${projectId}: ${executor.kind} on ${executor.connectionId}`,
        ...(executor.model === undefined ? [] : [`model ${executor.model}`]),
        ...(executor.effort === undefined ? [] : [`effort ${executor.effort}`]),
      ].join(", ");

/**
 * `maia session defaults show`: the harness, account, model and effort that
 * `session create --text` takes in this Project when it names none
 * (UXF-8-r1). The Node keeps them from the person's last Session; it writes
 * nothing.
 */
export const runSessionDefaultsShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set(["--project", "--workspace"]));
    requirePositionals(parsed.positionals, 0);
    const { call } = context.dependencies;
    if (call === undefined)
      return yield* new CliArgumentError("Session defaults are unavailable.");
    const target = defaultsScope(
      parsed.options.get("--project"),
      parsed.options.get("--workspace"),
    );
    if (target === undefined)
      return yield* new CliArgumentError(
        "Name one Workspace with '--workspace', or a Project with '--project'.",
      );
    const result = yield* call("session.defaults.show", target);
    return writeNodeResult(result, context, {
      refusalHint: defaultsHint,
      toResult: (value) => ({
        command: "session.defaults.show" as const,
        result: value,
      }),
      toText: ({ result: value }) => `${describeDefaults(value)}\n`,
    });
  });

export const runSessionShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(parsed.positionals, 1);
    const sessionId = parsed.positionals[0];
    if (sessionId === undefined) {
      throw new CliArgumentError("The session identifier is missing.");
    }
    const { showSession } = context.dependencies;
    const result = yield* showSession(sessionId, undefined, true);
    return writeSessionResult(result, context, (value) => ({
      command: "session.show",
      result: value,
    }));
  });

const NO_WORKTREE_PATH = {
  code: "resource_not_found",
  message: "The Session has no available worktree path on this Node.",
  retryable: false,
} as const;

export const runSessionOpen = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { positionals } = parseOptions(tokens, new Set());
    requirePositionals(positionals, 1);
    const sessionId = positionals[0];
    if (sessionId === undefined)
      throw new CliArgumentError("The session identifier is missing.");
    const shown = yield* context.dependencies.showSession(sessionId, true);
    if (!shown.ok) return reportError(shown.error, context);
    const path = shown.value.session.worktree?.path;
    if (path === undefined) return reportError(NO_WORKTREE_PATH, context);
    if (context.node === undefined || context.node === LOCAL_NODE)
      return yield* runEditorOpen(
        ["--session", shown.value.session.id],
        context,
      );
    writeSuccess(
      { command: "session.open", opened: false, path },
      context,
      (output) => output.path,
    );
    return 0;
  });

/** `maia session events list --session <session-id>`. */
export const runSessionEventsList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(
      tokens,
      new Set(["--after", "--limit", "--session"]),
    );
    requirePositionals(parsed.positionals, 0);
    const sessionId = requireSessionOption(parsed.options, "--session");
    const result = yield* context.dependencies.listSessionEvents({
      afterSessionCursor: readCursor(parsed.options.get("--after")),
      limit: readSessionEventPageSize(parsed.options.get("--limit")),
      sessionId,
    });
    return writeSessionResult(result, context, (value) => ({
      command: "session.events.list",
      result: value,
    }));
  });

const readStallAfter = (value: string | undefined): number | undefined =>
  value === undefined
    ? undefined
    : readDuration(value, "--stall-after", {
        max: MAX_SESSION_STALL_AFTER_SECONDS,
        min: MIN_SESSION_STALL_AFTER_SECONDS,
      });

/** Live runtime view of every running Session, or of the named ones. */
export const runSessionObserve = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set(["--stall-after"]));
    if (parsed.positionals.length > MAX_SESSION_OBSERVE_IDS)
      throw new CliArgumentError(
        `Observe at most ${String(MAX_SESSION_OBSERVE_IDS)} Sessions.`,
      );
    const stallAfterSeconds = readStallAfter(
      parsed.options.get("--stall-after"),
    );
    const { observeSessions } = context.dependencies;
    if (observeSessions === undefined)
      throw new CliArgumentError("Session observation is unavailable.");
    const result = yield* observeSessions({
      ...(parsed.positionals.length === 0
        ? {}
        : { sessionIds: parsed.positionals }),
      ...(stallAfterSeconds === undefined ? {} : { stallAfterSeconds }),
    });
    return writeSessionResult(result, context, (value) => ({
      command: "session.observe",
      result: value,
    }));
  });
