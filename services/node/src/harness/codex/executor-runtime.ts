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
  unavailableUnless,
} from "../registry/index.js";
import { requireExecutorHost } from "../sandbox-host/index.js";

import {
  type CodexExecutorDependencies,
  openCodexConversation,
} from "./session.js";
import { MINIMUM_CODEX_SESSION_VERSION } from "./session-protocol.js";

const turnRequestId = (turnId: string): string =>
  `codex.turn.${createHash("sha256").update(turnId).digest("hex").slice(0, 48)}`;

type ShownAuthorization =
  | undefined
  | {
      readonly authorization: {
        readonly executablePath: string;
        readonly state: string;
      };
    };

/** Launches the binary a human approved through integration apply, and no other. */
export const authorizedCodexExecutable = (
  show: () => Effect.Effect<ShownAuthorization, NodeRuntimeError>,
): CodexExecutorDependencies["resolveExecutable"] =>
  Effect.fn("CodexExecutor.resolveExecutable")(function* () {
    const shown = yield* show();
    if (shown?.authorization.state === "cleanup_unknown")
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "Codex's approval on this node is fenced after a cleanup Maia could not prove. End any leftover Codex or maia-process-host process, then run 'maia integration remove codex'. If it settles cleanup_unknown again, restart the Node and run it once more; then run 'maia integration plan codex' and 'apply'.",
        ),
      );
    if (shown?.authorization.state !== "active")
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "Codex is not authorized on this node. Run 'maia integration plan codex' and 'apply'.",
        ),
      );
    return {
      executable: shown.authorization.executablePath,
      prefixArguments: [],
    };
  });

/**
 * The approved binary first, then what the host's sandbox needs at that
 * access; a host-authority Session runs no sandbox and needs none.
 */
const usableAt =
  (dependencies: CodexExecutorDependencies) =>
  (access: "host" | "read" | "write"): Effect.Effect<void, NodeRuntimeError> =>
    dependencies
      .resolveExecutable()
      .pipe(
        Effect.andThen(
          access === "host"
            ? Effect.void
            : requireExecutorHost(
                dependencies.executorHost,
                "codex-cli",
                access,
              ),
        ),
      );

/**
 * Codex CLI vendor executor: one app-server thread per durable Session, its
 * items streamed to attached viewers when the Node passes its streams.
 */
export const makeCodexExecutorRuntime = (
  dependencies: CodexExecutorDependencies,
  options: {
    readonly admission?: SessionRuntimeAdmission;
    readonly streams?: Pick<SessionStreamHub, "openIngest">;
  } = {},
): Effect.Effect<ExecutorRuntimeService, never, Scope.Scope> =>
  makeConversationRuntimeService<ExecutorSessionActivationInput>(
    {
      executableVersion: "codex-app-server",
      openConversation: ({ activation, items, preparation, signals, wakes }) =>
        openCodexConversation({
          activation,
          dependencies,
          ...(items === undefined ? {} : { items }),
          ...(preparation === undefined ? {} : { preparation }),
          ...(signals === undefined ? {} : { signals }),
          ...(wakes === undefined ? {} : { wakes }),
        }),
      requireUsable: usableAt(dependencies),
      runtimeName: "codex_session",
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
 * Codex's native commands. The app-server takes a command as a request, so
 * the adapter starts `/review` with `review/start` and `/compact` with
 * `thread/compact/start`, which 0.153.0 already has and which takes no
 * instructions, so `/compact` runs alone; `/goal` reaches the
 * thread as text and is never Maia's authority (D-235); the refused ones
 * change what Maia owns. They hold from the oldest app-server protocol Maia
 * qualified.
 */
export const CODEX_COMMANDS: ExecutorCommands = {
  commands: [
    { class: "mutating", name: "compact", takesArguments: false },
    { class: "mutating", name: "goal" },
    { class: "read-only", name: "review" },
    { class: "refused", name: "cd", reason: "working-directory" },
    { class: "refused", name: "logout", reason: "login" },
    { class: "refused", name: "mcp", reason: "mcp-servers" },
    { class: "refused", name: "permissions", reason: "permissions" },
  ],
  from: MINIMUM_CODEX_SESSION_VERSION.join("."),
  transport: "app-server",
};

/**
 * What the Codex adapter implements today. `steer` is native: the running
 * turn takes the new input through `turn/steer` and ends once, with no
 * interrupt and no restart.
 */
export const codexCliRegistration = (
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
  commands: CODEX_COMMANDS,
  id: "codex-cli",
  runtime,
});

/**
 * The Codex runtime with the registration the Node adds to its registry,
 * which reports why it cannot run a Session: no approved binary, or one
 * fenced.
 */
export const makeCodexExecutorRegistration = (
  ...parameters: Parameters<typeof makeCodexExecutorRuntime>
) =>
  Effect.map(makeCodexExecutorRuntime(...parameters), (runtime) => ({
    ...codexCliRegistration(runtime),
    unavailable: unavailableUnless(parameters[0].resolveExecutable),
  }));
