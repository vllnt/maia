import { createHash } from "node:crypto";

import { Effect, type Scope } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { SessionRuntimeAdmission } from "../../session/runtime/index.js";
import type { SessionStreamHub } from "../../session/stream/index.js";
import {
  type ExecutorRegistration,
  type ExecutorRuntimeService,
  type ExecutorSessionActivationInput,
  makeConversationRuntimeService,
} from "../conversation/index.js";
import {
  declareCapabilities,
  type ExecutorCommands,
} from "../registry/index.js";
import { requireExecutorHost } from "../sandbox-host/index.js";

import {
  type ClaudeExecutorDependencies,
  openClaudeConversation,
  sweepClaudeSettingsFiles,
} from "./session.js";

const turnRequestId = (turnId: string): string =>
  `claude.turn.${createHash("sha256").update(turnId).digest("hex").slice(0, 48)}`;

type ShownAuthorization =
  | undefined
  | {
      readonly authorization: {
        readonly executablePath: string;
        readonly executableSha256?: string;
        readonly state: string;
      };
    };

/** Launches the `claude` copy a human approved through integration apply. */
export const authorizedClaudeExecutable = (
  show: () => Effect.Effect<ShownAuthorization, NodeRuntimeError>,
): ClaudeExecutorDependencies["resolveExecutable"] =>
  Effect.fn("ClaudeExecutor.resolveExecutable")(function* () {
    const shown = yield* show();
    if (shown?.authorization.state === "cleanup_unknown")
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "Claude Code's approval on this node is fenced after a cleanup Maia could not prove. End any Claude Code or maia-process-host process left from before a crash, then run 'maia integration remove claude-code', 'plan' and 'apply'.",
        ),
      );
    if (shown?.authorization.state !== "active")
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "Claude Code is not authorized on this node. Run 'maia integration plan claude-code' and 'apply'.",
        ),
      );
    return {
      executable: shown.authorization.executablePath,
      ...(shown.authorization.executableSha256 === undefined
        ? {}
        : { executableSha256: shown.authorization.executableSha256 }),
    };
  });

/**
 * The approved binary first, then what the host's sandbox needs at that
 * access; a host-authority Session runs no sandbox and needs none.
 */
const usableAt =
  (dependencies: ClaudeExecutorDependencies) =>
  (access: "host" | "read" | "write"): Effect.Effect<void, NodeRuntimeError> =>
    dependencies
      .resolveExecutable()
      .pipe(
        Effect.andThen(
          access === "host"
            ? Effect.void
            : requireExecutorHost(
                dependencies.executorHost,
                "claude-code",
                access,
              ),
        ),
      );

type ClaudeRuntimeOptions = {
  readonly admission?: SessionRuntimeAdmission;
  readonly streams?: Pick<SessionStreamHub, "openIngest">;
};

/** One Agent SDK session per durable Session, its items streamed to attached viewers when the Node passes its streams. */
const claudeConversations = (
  dependencies: ClaudeExecutorDependencies,
  options: ClaudeRuntimeOptions,
): Effect.Effect<ExecutorRuntimeService, never, Scope.Scope> =>
  makeConversationRuntimeService<ExecutorSessionActivationInput>(
    {
      executableVersion: "claude-code",
      openConversation: ({ activation, items, preparation, signals, wakes }) =>
        openClaudeConversation({
          activation,
          dependencies,
          ...(items === undefined ? {} : { items }),
          ...(preparation === undefined ? {} : { preparation }),
          ...(signals === undefined ? {} : { signals }),
          ...(wakes === undefined ? {} : { wakes }),
        }),
      requireUsable: usableAt(dependencies),
      runtimeName: "claude_session",
    },
    {
      ...(options.admission === undefined
        ? {}
        : { admission: options.admission }),
      requestIdFor: turnRequestId,
      ...(options.streams === undefined ? {} : { streams: options.streams }),
    },
  );

/**
 * Claude Code vendor executor. It first sweeps the settings files a crashed
 * Node left in the private state the Node names, before it admits a Session.
 */
export const makeClaudeExecutorRuntime = (
  dependencies: ClaudeExecutorDependencies,
  options: ClaudeRuntimeOptions = {},
): Effect.Effect<ExecutorRuntimeService, never, Scope.Scope> =>
  Effect.andThen(
    dependencies.nodePrivateRoot === undefined
      ? Effect.void
      : sweepClaudeSettingsFiles(dependencies.nodePrivateRoot),
    claudeConversations(dependencies, options),
  );

/**
 * Claude Code's native commands. The Agent SDK takes a command as the text of
 * a prompt, so Maia sends the command line as the turn's text. `/compact`
 * rewrites the conversation; `/goal` sets the harness's own goal, which is
 * never Maia's authority (D-235): the stored goal does not change. The
 * refused ones change what Maia owns. A Project's own commands are the
 * Markdown files of its `.claude/commands` folder, which Claude Code runs
 * when a message starts with one.
 */
export const CLAUDE_CODE_COMMANDS: ExecutorCommands = {
  commands: [
    { class: "mutating", name: "compact" },
    { class: "mutating", name: "goal" },
    { class: "refused", name: "add-dir", reason: "working-directory" },
    {
      class: "refused",
      name: "login",
      operation: "connection.login.start",
      reason: "login",
    },
    { class: "refused", name: "logout", reason: "login" },
    { class: "refused", name: "mcp", reason: "mcp-servers" },
    { class: "refused", name: "permissions", reason: "permissions" },
  ],
  from: "2.1.302",
  projectCommands: ".claude/commands",
  transport: "agent-sdk",
};

/**
 * What the Claude Code adapter implements today. Steer is native: the message
 * joins the running turn, which keeps its in-flight work and settles once with
 * the steered answer. Plan mode is a host-authority permission value the vendor
 * enforces, not a Session capability.
 */
export const claudeCodeRegistration = (
  runtime: ExecutorRuntimeService,
): ExecutorRegistration => ({
  capabilities: declareCapabilities({
    approvals: true,
    attachments: true,
    interrupt: true,
    policyEnforcement: true,
    queue: true,
    resume: true,
    steer: true,
    streaming: true,
    toolsAndMcp: true,
    turnStart: true,
  }),
  commands: CLAUDE_CODE_COMMANDS,
  id: "claude-code",
  runtime,
});

/** The Claude Code runtime with the registration the Node adds to its registry. */
export const makeClaudeExecutorRegistration = (
  ...parameters: Parameters<typeof makeClaudeExecutorRuntime>
) =>
  Effect.map(makeClaudeExecutorRuntime(...parameters), claudeCodeRegistration);
