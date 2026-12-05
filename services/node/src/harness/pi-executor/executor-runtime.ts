import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

import { Effect, Option, type Scope } from "effect";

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
import type { PiExecutable, PiExecutorId } from "./launch.js";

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

/** Launches the executable a person approved through integration apply, and no other. */
export const authorizedPiExecutable = (
  executorId: PiExecutorId,
  show: () => Effect.Effect<ShownAuthorization, NodeRuntimeError>,
): (() => Effect.Effect<PiExecutable, NodeRuntimeError>) =>
  Effect.fn("PiExecutor.resolveExecutable")(function* () {
    const shown = yield* show();
    if (shown?.authorization.state === "cleanup_unknown")
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          `The ${executorId} approval on this node is fenced after a cleanup Maia could not prove. End any leftover agent process, then run 'maia integration remove ${executorId}'. If it settles cleanup_unknown again, restart the Node and run it once more; then run 'maia integration plan ${executorId}' and 'apply'.`,
        ),
      );
    if (shown?.authorization.state !== "active")
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          `${executorId} is not authorized on this node. Run 'maia integration plan ${executorId}' and 'apply'.`,
        ),
      );
    return {
      executable: shown.authorization.executablePath,
      prefixArguments: [],
    };
  });

/**
 * Why a Pi RPC executor cannot run a Session now: no executable of its name
 * on the Node's PATH, then none a person approved or one fenced; undefined
 * while it can. `executors show` and `executors list` report it.
 */
export const piExecutorUnavailable =
  (
    findOnPath: () => Effect.Effect<unknown, NodeRuntimeError>,
    resolveExecutable: () => Effect.Effect<unknown, NodeRuntimeError>,
  ) =>
  (): Effect.Effect<string | undefined> =>
    findOnPath().pipe(
      Effect.andThen(resolveExecutable),
      Effect.flip,
      Effect.map(({ message }) => message),
      Effect.option,
      Effect.map(Option.getOrUndefined),
    );

/** Launches the `maia` executable a person approved, and no other. */
export const authorizedMaiaAgentExecutable = (
  show: () => Effect.Effect<ShownAuthorization, NodeRuntimeError>,
) => authorizedPiExecutable("maia-agent", show);

/**
 * The executor runs reading Sessions, once a person approves its executable;
 * any other access fails with the reason before Maia reads the approval.
 */
export const requireReadingSession =
  (
    executorId: PiExecutorId,
    resolveExecutable: PiExecutorDependencies["resolveExecutable"],
  ) =>
  (access: string): Effect.Effect<void, NodeRuntimeError> =>
    access === "read"
      ? resolveExecutable().pipe(Effect.asVoid)
      : Effect.fail(
          makeNodeRuntimeError(
            "command_not_implemented",
            `The ${executorId} executor runs reading Sessions only; start a coding or host Session on claude-code or codex-cli.`,
          ),
        );

type RuntimeOptions = {
  readonly admission?: SessionRuntimeAdmission;
  readonly streams?: Pick<SessionStreamHub, "openIngest">;
};

/**
 * A Pi RPC executor: official Pi RPC, one Pi session per durable Session. It
 * runs reading Sessions: Pi's read tools stay inside the worktree, and the
 * agent asks a person through Maia's question tool.
 */
export const makePiExecutorRuntime = (
  executorId: PiExecutorId,
  dependencies: PiExecutorDependencies,
  options: RuntimeOptions = {},
): Effect.Effect<ExecutorRuntimeService, never, Scope.Scope> =>
  makeConversationRuntimeService<ExecutorSessionActivationInput>(
    {
      executableVersion: `${executorId}-rpc`,
      openConversation: ({ activation, items }) =>
        openPiExecutorConversation({
          activation,
          dependencies,
          executorId,
          ...(items === undefined ? {} : { items }),
        }),
      requireUsable: requireReadingSession(
        executorId,
        dependencies.resolveExecutable,
      ),
      runtimeName: `${executorId.replaceAll("-", "_")}_session`,
    },
    { ...options, requestIdFor: turnRequestId },
  );

/** The Maia agent executor: `maia agent --rpc`, official Pi RPC over Maia's kernel. */
export const makeMaiaAgentExecutorRuntime = (
  dependencies: PiExecutorDependencies,
  options: RuntimeOptions = {},
) => makePiExecutorRuntime("maia-agent", dependencies, options);

/**
 * The extension file this Node's `@maiaos/agent` ships, or nothing when the
 * package cannot resolve it; a pi launch without one fails closed.
 */
const shippedPiExtension = Effect.try(() =>
  fileURLToPath(import.meta.resolve("@maiaos/agent/pi-rpc-extension")),
).pipe(Effect.option);

/** The pi executor: the official `pi --mode rpc` with Maia's extension, the one this Node's `@maiaos/agent` ships. */
export const makePiRpcExecutorRuntime = (
  dependencies: Omit<PiExecutorDependencies, "piExtension">,
  options: RuntimeOptions = {},
) =>
  Effect.flatMap(shippedPiExtension, (piExtension) =>
    makePiExecutorRuntime(
      "pi",
      {
        ...dependencies,
        ...Option.match(piExtension, {
          onNone: () => ({}),
          onSome: (path) => ({ piExtension: path }),
        }),
      },
      options,
    ),
  );

/**
 * What a Pi RPC adapter implements. `steer` is native: Pi's `steer` command
 * takes the input into the running turn, which settles once.
 */
const PI_CAPABILITIES = declareCapabilities({
  approvals: true,
  interrupt: true,
  queue: true,
  resume: true,
  steer: true,
  streaming: true,
  turnStart: true,
});

/** The Maia agent's registration. */
export const maiaAgentRegistration = (
  runtime: ExecutorRuntimeService,
): ExecutorRegistration => ({
  capabilities: PI_CAPABILITIES,
  id: "maia-agent",
  runtime,
});

/** The pi executor's registration. */
export const piRegistration = (
  runtime: ExecutorRuntimeService,
): ExecutorRegistration => ({
  capabilities: PI_CAPABILITIES,
  id: "pi",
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

/** The pi runtime with the registration the Node adds to its registry. */
export const makePiExecutorRegistration = (
  ...parameters: Parameters<typeof makePiRpcExecutorRuntime>
) => Effect.map(makePiRpcExecutorRuntime(...parameters), piRegistration);
