import { createHash } from "node:crypto";

import type {
  SessionArchiveParameters,
  SessionCreateParameters,
  SessionPinParameters,
  SessionRenameParameters,
  SessionSettingsSetParameters,
  SessionStartParameters,
  SessionUnarchiveParameters,
} from "@maiaos/protocol";
import { EXECUTOR_IDS } from "@maiaos/protocol";

const effortDigestPart = (
  parameters: SessionCreateParameters,
): readonly string[] =>
  parameters.effort === undefined ? [] : ["effort", parameters.effort];

/**
 * An Agent, a named account, an executor kind the Node resolves, or a Maia
 * agent. A gateway's executor kind and model, and an effort, extend the
 * selection part, so a request without them keeps its earlier digest.
 */
const selectionDigestPart = (
  parameters: SessionCreateParameters,
): readonly string[] | string => {
  if (parameters.agentId !== undefined) return ["agent", parameters.agentId];
  if (parameters.connectionId !== undefined)
    return [
      "executor",
      parameters.connectionId,
      ...(parameters.executor === undefined
        ? []
        : ["executor-kind", parameters.executor]),
      ...(parameters.model === undefined ? [] : ["model", parameters.model]),
      ...effortDigestPart(parameters),
    ];
  return parameters.executor === undefined
    ? EXECUTOR_IDS.pi
    : ["executor-kind", parameters.executor, ...effortDigestPart(parameters)];
};

/** A coding Session's base ref, and the branch it names when it does. */
const worktreeDigestPart = (
  parameters: SessionCreateParameters,
): readonly (readonly string[])[] =>
  parameters.worktree === undefined
    ? []
    : [
        [
          "worktree",
          parameters.worktree.baseRef,
          ...(parameters.worktree.branch === undefined
            ? []
            : [parameters.worktree.branch]),
        ],
      ];

/** The parent-wake choice and the first goal, each counted when given. */
const wakeAndGoalDigestParts = (
  parameters: SessionCreateParameters,
): readonly (readonly string[])[] => [
  ...(parameters.wakeOnChildSettle === undefined
    ? []
    : [
        parameters.wakeOnChildSettle
          ? ["wake-on-child-settle"]
          : ["wake-on-child-settle", "off"],
      ]),
  ...(parameters.goal === undefined
    ? []
    : [
        [
          "goal",
          parameters.goal.text,
          // Each line as its text and check, whatever order the keys came in.
          ...(parameters.goal.dod ?? []).flatMap(({ run, text }) => [
            text,
            run ?? "",
          ]),
        ],
      ]),
];

/**
 * A role, a parent the Node stamps for a Session that creates a child, a
 * worktree, a start directory, a title, labels, host authority with its
 * permission mode, the parent-wake opt-in, a first goal and the tool set join
 * the digest when present, so earlier commands keep theirs.
 */
const optionalCreateDigestParts = (
  parameters: SessionCreateParameters,
  parentSessionId: string | undefined,
): readonly (readonly string[])[] => [
  ...(parameters.role === undefined ? [] : [["role", parameters.role]]),
  ...(parentSessionId === undefined ? [] : [["parent", parentSessionId]]),
  ...worktreeDigestPart(parameters),
  ...(parameters.title === undefined ? [] : [["title", parameters.title]]),
  ...(parameters.cwd === undefined ? [] : [["cwd", parameters.cwd]]),
  ...(parameters.labels === undefined
    ? []
    : [
        [
          "labels",
          ...Object.entries(parameters.labels)
            .map(([key, value]) => `${key}=${value}`)
            .sort(),
        ],
      ]),
  ...(parameters.hostAuthority === undefined
    ? []
    : [["host-authority", parameters.permission ?? ""]]),
  ...wakeAndGoalDigestParts(parameters),
  ...(parameters.tools === undefined ? [] : [["tools", ...parameters.tools]]),
  ...(parameters.mcpServers === undefined
    ? []
    : [["mcp-servers", ...parameters.mcpServers]]),
];

export const sessionCreateRequestDigest = (
  parameters: SessionCreateParameters,
  parentSessionId?: string,
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        "session.create",
        parameters.commandId,
        parameters.expectedRevision,
        selectionDigestPart(parameters),
        parameters.workspaceId,
        ...(parameters.definitionRef === undefined
          ? []
          : [
              [
                parameters.definitionRef.key,
                parameters.definitionRef.version,
                parameters.definitionRef.contentDigest,
              ],
            ]),
        ...optionalCreateDigestParts(parameters, parentSessionId),
      ]),
    )
    .digest("hex");

/** Stop, resume and archive share start's compare-and-set input, bound to their method. */
export const sessionLifecycleRequestDigest = (
  method: "session.archive" | "session.resume" | "session.stop",
  parameters: SessionStartParameters,
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        method,
        parameters.commandId,
        parameters.expectedRevision,
        parameters.sessionId,
      ]),
    )
    .digest("hex");

/**
 * The archive's identity: the lifecycle input plus the summary and transcript
 * path the caller asks to keep. Without either it equals the lifecycle digest,
 * so an archive receipt that predates them still replays.
 */
export const sessionArchiveRequestDigest = (
  parameters: SessionArchiveParameters,
): string =>
  parameters.summary === undefined && parameters.transcriptPath === undefined
    ? sessionLifecycleRequestDigest("session.archive", parameters)
    : createHash("sha256")
        .update(
          JSON.stringify([
            "session.archive",
            parameters.commandId,
            parameters.expectedRevision,
            parameters.sessionId,
            parameters.summary ?? "",
            parameters.transcriptPath ?? "",
          ]),
        )
        .digest("hex");

export const sessionStartRequestDigest = (
  parameters: SessionStartParameters,
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        "session.start",
        parameters.commandId,
        parameters.expectedRevision,
        parameters.sessionId,
      ]),
    )
    .digest("hex");

export const sessionRenameRequestDigest = (
  parameters: SessionRenameParameters,
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        "session.rename",
        parameters.commandId,
        parameters.expectedRevision,
        parameters.sessionId,
        parameters.title,
      ]),
    )
    .digest("hex");

export const sessionSettingsSetRequestDigest = (
  parameters: SessionSettingsSetParameters,
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        "session.settings.set",
        parameters.commandId,
        parameters.effort === null ? { default: true } : parameters.effort,
        parameters.expectedRevision,
        parameters.model,
        parameters.sessionId,
      ]),
    )
    .digest("hex");

export const sessionUnarchiveRequestDigest = (
  parameters: SessionUnarchiveParameters,
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        "session.unarchive",
        parameters.commandId,
        parameters.expectedRevision,
        parameters.sessionId,
      ]),
    )
    .digest("hex");

export const sessionPinRequestDigest = (
  parameters: SessionPinParameters,
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        "session.pin",
        parameters.commandId,
        parameters.expectedRevision,
        parameters.sessionId,
        parameters.pinned,
      ]),
    )
    .digest("hex");
