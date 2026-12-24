import type {
  PermissionOption,
  PermissionOptionKind,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionNotification,
  ToolKind,
} from "@agentclientprotocol/sdk";
import { MAX_TURN_RESPONSE_BYTES } from "@maiaos/protocol";
import { Deferred, Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  type SessionItemSink,
  utf8Prefix,
} from "../../../session/stream/index.js";
import type { AcpEntry } from "../../acp-entry/index.js";
import type {
  WorkerApprovalAsk,
  WorkerApprovalOutcome,
  WorkerApprovals,
} from "../../conversation/index.js";

import {
  failOnEnd,
  type Fatal,
  MAX_OPEN_TOOL_CALLS,
  modeOptionValue,
  type OpenInput,
  type State,
  toolItem,
  type Turn,
  type Update,
} from "./state.js";

/** Reports a tool call the agent starts, and the end of one it finishes. */
const reportTool = (
  state: State,
  items: SessionItemSink | undefined,
  update: Update,
) => {
  if (update.sessionUpdate === "tool_call") {
    if (state.titles.size < MAX_OPEN_TOOL_CALLS)
      state.titles.set(update.toolCallId, update.title);
    items?.itemStarted({
      item: toolItem(update.title),
      key: update.toolCallId,
    });
    return;
  }
  if (update.sessionUpdate !== "tool_call_update") return;
  const { content, status, title, toolCallId } = update;
  if (status !== "completed" && status !== "failed") return;
  const name = title ?? state.titles.get(toolCallId) ?? "tool";
  state.titles.delete(toolCallId);
  items?.itemCompleted({
    item: toolItem(name, content),
    key: toolCallId,
    status,
  });
};

/** Adds a chunk to the turn's text until it reaches the turn response cap. */
const appendText = (turn: Turn, chunk: string) => {
  if (turn.textBytes >= MAX_TURN_RESPONSE_BYTES) return;
  turn.textBytes += Buffer.byteLength(chunk, "utf8");
  turn.text =
    turn.textBytes > MAX_TURN_RESPONSE_BYTES
      ? utf8Prefix(turn.text + chunk, MAX_TURN_RESPONSE_BYTES)
      : turn.text + chunk;
};

/** Why a Session refuses an entry with no mode that keeps a reading Session from changing anything. */
export const readModeRefusal = (entry: AcpEntry): NodeRuntimeError =>
  makeNodeRuntimeError(
    "command_not_implemented",
    `The ${entry.id} executor cannot keep a reading Session read-only, so it runs no Session.`,
  );

/** Refuses an entry without OS-level workspace immutability and verified read mode (F1). */
export const requireAcpReadMode = (
  entry: AcpEntry,
  platform: NodeJS.Platform = process.platform,
): Effect.Effect<void, NodeRuntimeError> => {
  if (entry.readMode === "unenforced")
    return Effect.fail(readModeRefusal(entry));
  return entry.readMode.enforcedPlatforms.includes(platform)
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          `The ${entry.id} executor cannot enforce an OS-level read-only workspace on ${platform}, so it runs no Session.`,
        ),
      );
};

/** Why a Session fails when the agent does not hold the entry's read mode. */
export const readModeFailure = (
  entry: AcpEntry,
  modeId: string,
  reason: string,
) =>
  makeNodeRuntimeError(
    "configuration_invalid",
    `The ${entry.id} executor did not confirm its read mode '${modeId}' (${reason}), so Maia ends the Session.`,
  );

export type Updates = {
  readonly entry: AcpEntry;
  readonly fatal: Fatal;
  readonly items?: SessionItemSink;
  readonly state: State;
};

/** An agent that leaves the entry's read mode fails the conversation and its turn. */
const onModeChange = (
  { entry, fatal, state }: Updates,
  currentModeId: string,
) =>
  entry.readMode === "unenforced" || currentModeId === entry.readMode.modeId
    ? Effect.void
    : failOnEnd(
        state,
        fatal,
        readModeFailure(
          entry,
          entry.readMode.modeId,
          `it switched to '${currentModeId}'`,
        ),
      );

/**
 * Maps one `session/update` of the running turn onto the turn's text and the
 * Session item stream. A loaded session replays its history before any
 * turn, and the adapter counts none of that replay as new.
 */
export const onUpdate =
  (updates: Updates) =>
  ({ sessionId, update }: SessionNotification): Effect.Effect<void> =>
    Effect.suspend(() => {
      const { entry, items, state } = updates;
      if (sessionId !== state.sessionId) return Effect.void;
      if (
        update.sessionUpdate === "current_mode_update" ||
        update.sessionUpdate === "config_option_update"
      ) {
        const mode =
          update.sessionUpdate === "current_mode_update"
            ? update.currentModeId
            : modeOptionValue(entry, update.configOptions);
        if (mode === undefined) return Effect.void;
        state.observedMode = mode;
        return state.readModeArmed ? onModeChange(updates, mode) : Effect.void;
      }
      const { turn } = state;
      if (turn === undefined) return Effect.void;
      if (
        update.sessionUpdate === "agent_message_chunk" &&
        update.content.type === "text"
      )
        appendText(turn, update.content.text);
      reportTool(state, items, update);
      return Effect.void;
    });

const approvalKind = (
  kind: null | ToolKind | undefined,
): WorkerApprovalAsk["kind"] => {
  if (kind === "execute") return "command";
  return kind === "edit" || kind === "delete" || kind === "move"
    ? "file_change"
    : "tool";
};

const optionOf = (
  options: readonly PermissionOption[],
  kinds: readonly PermissionOptionKind[],
) => kinds.flatMap((kind) => options.filter((option) => option.kind === kind));

const CANCELLED: RequestPermissionResponse = {
  outcome: { outcome: "cancelled" },
};

/**
 * The option a person's decision selects. Approvals select `allow_once` alone
 * and refuse `allow_always` until proved Session-local (F4); denials select a
 * reject. Without a matching option the adapter cancels the request.
 */
export const permissionResponse = (
  options: readonly PermissionOption[],
  outcome: WorkerApprovalOutcome,
): RequestPermissionResponse => {
  const chosen =
    outcome.decision === "approve"
      ? optionOf(options, ["allow_once"])[0]
      : optionOf(options, ["reject_once", "reject_always"])[0];
  return chosen === undefined
    ? CANCELLED
    : { outcome: { optionId: chosen.optionId, outcome: "selected" } };
};

const NO_ONE: WorkerApprovalOutcome = {
  decision: "deny",
  reason: "No person can answer here.",
};

/**
 * The tool kinds that change nothing. Every ACP Session reads, so the
 * adapter refuses a request of any other kind, or of none, without asking
 * anyone: an agent in its read mode may still ask to edit or run a command
 * (ACP-2). Seatbelt stays the boundary; this keeps such asks from a person.
 * A person decides each ask of these kinds, and Maia approves none itself.
 */
const READ_ONLY_KINDS: ReadonlySet<null | ToolKind | undefined> = new Set([
  "fetch",
  "read",
  "search",
  "think",
]);

const READING: WorkerApprovalOutcome = {
  decision: "deny",
  reason: "A reading Session changes nothing.",
};

const summaryOf = ({ toolCall }: RequestPermissionRequest): string => {
  const title =
    toolCall.title ?? toolCall.name ?? "The agent asks to use a tool.";
  return toolCall.rawInput === undefined
    ? title
    : `${title}\n${JSON.stringify(toolCall.rawInput, undefined, 2)}`;
};

type Asker = Pick<OpenInput, "activation" | "entry" | "items"> & {
  readonly approvals?: WorkerApprovals;
};

/** The request as a person reads it. Suppresses "Always in this Session" (F4). */
const askOf = (
  { activation, entry }: Asker,
  request: RequestPermissionRequest,
  turnId: string,
): WorkerApprovalAsk => ({
  executor: entry.id,
  forSessionOffered: false,
  kind: approvalKind(request.toolCall.kind),
  reason: `${entry.label} asks before it uses a tool.`,
  sessionId: activation.sessionId,
  summary: summaryOf(request),
  turnId,
  workspaceId: activation.workspaceId,
});

/**
 * Holds one permission request to read for a person and refuses any
 * other. Interrupting the turn cancels the request, as ACP asks of a client.
 */
export const onPermission =
  (state: State, asker: Asker) =>
  (
    request: RequestPermissionRequest,
  ): Effect.Effect<RequestPermissionResponse> =>
    Effect.suspend(() => {
      if (!READ_ONLY_KINDS.has(request.toolCall.kind))
        return Effect.succeed(permissionResponse(request.options, READING));
      const { turn } = state;
      const { approvals, items } = asker;
      if (approvals === undefined || turn === undefined)
        return Effect.succeed(permissionResponse(request.options, NO_ONE));
      return Effect.raceFirst(
        Effect.map(
          approvals.ask(askOf(asker, request, turn.turnId), items),
          (outcome) => permissionResponse(request.options, outcome),
        ),
        Effect.as(Deferred.await(turn.cancelled), CANCELLED),
      );
    });
