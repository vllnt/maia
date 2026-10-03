import { createHash } from "node:crypto";

import { Effect, type Scope } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { SessionRuntimeAdmission } from "../../session/runtime/index.js";
import type { SessionStreamHub } from "../../session/stream/index.js";
import {
  type ExecutorRuntimeService,
  type ExecutorSessionActivationInput,
  makeConversationRuntimeService,
} from "../conversation/index.js";

import {
  type CodexExecutorDependencies,
  openCodexConversation,
} from "./session.js";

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
          "Codex's approval on this node is fenced after a cleanup Maia could not prove. End any Codex or maia-process-host process left from before a crash, then run 'maia integration remove codex', 'plan' and 'apply'.",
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
 * Codex's own sandbox on Linux is bubblewrap, which must change the mount
 * topology, and Landlock forbids that inside the domain the Linux process
 * host gives every worker tree. Every Codex Session there would fail at
 * `thread/start`, so creation refuses it with the reason instead.
 */
export const requireCodexPlatform = (
  platform: NodeJS.Platform,
): Effect.Effect<void, NodeRuntimeError> =>
  platform === "linux"
    ? Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "Codex Sessions cannot run on a Linux Node yet: Codex's sandbox (bubblewrap) cannot start inside the Landlock domain of Maia's Linux process host. Run Codex Sessions on a macOS Node.",
        ),
      )
    : Effect.void;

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
      openConversation: ({ activation, items, preparation }) =>
        openCodexConversation({
          activation,
          dependencies,
          ...(items === undefined ? {} : { items }),
          ...(preparation === undefined ? {} : { preparation }),
        }),
      requireUsable: requireCodexPlatform(
        dependencies.platform ?? process.platform,
      ).pipe(Effect.andThen(dependencies.resolveExecutable()), Effect.asVoid),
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
