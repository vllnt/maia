import { createHash } from "node:crypto";

import { EXECUTOR_IDS } from "@maiaos/protocol";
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
import { declareCapabilities } from "../registry/index.js";

import {
  openPiExecutorConversation,
  type PiExecutorDependencies,
} from "./conversation.js";
import type { PiExecutable } from "./launch.js";

const turnRequestId = (turnId: string): string =>
  `pi.turn.${createHash("sha256").update(turnId).digest("hex").slice(0, 48)}`;

type ShownAuthorization =
  | undefined
  | {
      readonly authorization: {
        readonly executablePath: string;
        readonly state: string;
      };
    };

/** Launches the `maia` executable a person approved through integration apply, and no other. */
export const authorizedMaiaAgentExecutable = (
  show: () => Effect.Effect<ShownAuthorization, NodeRuntimeError>,
): (() => Effect.Effect<PiExecutable, NodeRuntimeError>) =>
  Effect.fn("MaiaAgentExecutor.resolveExecutable")(function* () {
    const shown = yield* show();
    if (shown?.authorization.state === "cleanup_unknown")
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "The maia-agent approval on this node is fenced after a cleanup Maia could not prove. End any agent process left from before a crash, then run 'maia integration remove maia-agent', 'plan' and 'apply'.",
        ),
      );
    if (shown?.authorization.state !== "active")
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "maia-agent is not authorized on this node. Run 'maia integration plan maia-agent' and 'apply'.",
        ),
      );
    return {
      executable: shown.authorization.executablePath,
      prefixArguments: [],
    };
  });

/**
 * The executor runs reading Sessions, once a person approves its executable;
 * any other access fails with the reason before Maia reads the approval.
 */
export const requireReadingSession =
  (resolveExecutable: PiExecutorDependencies["resolveExecutable"]) =>
  (access: string): Effect.Effect<void, NodeRuntimeError> =>
    access === "read"
      ? resolveExecutable().pipe(Effect.asVoid)
      : Effect.fail(
          makeNodeRuntimeError(
            "command_not_implemented",
            "The maia-agent executor runs reading Sessions only; start a coding or host Session on claude-code or codex-cli.",
          ),
        );

/**
 * The Maia agent executor: `maia agent --rpc`, official Pi RPC over Maia's
 * kernel, one Pi session per durable Session. It runs reading Sessions: the
 * agent keeps Pi's read tools inside its worktree and asks a person through
 * its question tool.
 */
export const makeMaiaAgentExecutorRuntime = (
  dependencies: PiExecutorDependencies,
  options: {
    readonly admission?: SessionRuntimeAdmission;
    readonly streams?: Pick<SessionStreamHub, "openIngest">;
  } = {},
): Effect.Effect<ExecutorRuntimeService, never, Scope.Scope> =>
  makeConversationRuntimeService<ExecutorSessionActivationInput>(
    {
      executableVersion: "maia-agent-rpc",
      openConversation: ({ activation, items }) =>
        openPiExecutorConversation({
          activation,
          dependencies,
          executorId: EXECUTOR_IDS.maiaAgent,
          ...(items === undefined ? {} : { items }),
        }),
      requireUsable: requireReadingSession(dependencies.resolveExecutable),
      runtimeName: "maia_agent_session",
    },
    {
      ...options,
      requestIdFor: turnRequestId,
    },
  );

/**
 * What the Maia agent adapter implements. `steer` is native: Pi's `steer`
 * command takes the input into the running turn, which settles once.
 */
export const maiaAgentRegistration = (
  runtime: ExecutorRuntimeService,
): ExecutorRegistration => ({
  capabilities: declareCapabilities({
    approvals: true,
    interrupt: true,
    queue: true,
    resume: true,
    steer: true,
    streaming: true,
    turnStart: true,
  }),
  id: "maia-agent",
  runtime,
});

/** The Maia agent runtime with the registration the Node adds to its registry. */
export const makeMaiaAgentExecutorRegistration = (
  ...parameters: Parameters<typeof makeMaiaAgentExecutorRuntime>
) =>
  Effect.map(
    makeMaiaAgentExecutorRuntime(...parameters),
    maiaAgentRegistration,
  );
