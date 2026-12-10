import { createHash } from "node:crypto";

import { Effect, Option, Ref, type Scope } from "effect";

import { acpVouchPolicyRevision } from "../../integration-authorization/index.js";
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
import { type AcpEntry, declareCapabilities } from "../registry/index.js";

import {
  type AcpExecutorDependencies,
  openAcpConversation,
  requireAcpReadMode,
} from "./conversation.js";

const turnRequestId = (turnId: string): string =>
  `acp.turn.${createHash("sha256").update(turnId).digest("hex").slice(0, 48)}`;

type ShownAuthorization =
  | undefined
  | {
      readonly authorization: {
        readonly executablePath: string;
        readonly ownerKinds?: readonly string[];
        readonly state: string;
        readonly vouchPolicyRevision?: string;
      };
    };

/** Launches the executable a person approved for the entry's owner and pinned argv policy (B3). */
export const authorizedAcpExecutable = (
  entry: Pick<AcpEntry, "id" | "ownerKind" | "serverArguments">,
  show: () => Effect.Effect<ShownAuthorization, NodeRuntimeError>,
): (() => Effect.Effect<string, NodeRuntimeError>) =>
  Effect.fn("Acp.resolveExecutable")(function* () {
    const shown = yield* show();
    if (shown?.authorization.state === "cleanup_unknown")
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          `The ${entry.id} approval on this node is fenced after a cleanup Maia could not prove. End any leftover agent process, then run 'maia integration remove ${entry.id}'. If it settles cleanup_unknown again, restart the Node and run it once more; then run 'maia integration plan ${entry.id}' and 'apply'.`,
        ),
      );
    if (
      shown?.authorization.state !== "active" ||
      shown.authorization.vouchPolicyRevision !==
        acpVouchPolicyRevision(entry) ||
      shown.authorization.ownerKinds?.includes(entry.ownerKind) !== true
    )
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          `${entry.id} is not authorized for the current launch policy on this node. Run 'maia integration plan ${entry.id}' and 'apply'.`,
        ),
      );
    return shown.authorization.executablePath;
  });

/**
 * A Session the executor can run: a reading one, on an entry that declares
 * a read mode, on a CLI that did not answer as signed out, once a person
 * approved its executable. Each refusal names its reason before Maia reads
 * the approval.
 */
export const requireUsableAcpSession =
  (
    entry: AcpEntry,
    input: {
      readonly platform?: NodeJS.Platform;
      readonly resolveExecutable: AcpExecutorDependencies["resolveExecutable"];
      readonly signedOut: Effect.Effect<boolean>;
    },
  ) =>
  (access: string): Effect.Effect<void, NodeRuntimeError> =>
    Effect.gen(function* () {
      if (access !== "read")
        return yield* Effect.fail(
          makeNodeRuntimeError(
            "command_not_implemented",
            `The ${entry.id} executor runs reading Sessions only; start a coding or host Session on claude-code or codex-cli.`,
          ),
        );
      yield* requireAcpReadMode(entry, input.platform);
      if (yield* input.signedOut)
        return yield* Effect.fail(
          makeNodeRuntimeError(
            "authentication_failed",
            `The ${entry.label} CLI answered that it is not signed in on this node: ${entry.signInStep}.`,
          ),
        );
      yield* input.resolveExecutable();
    });

type RuntimeOptions = {
  readonly admission?: SessionRuntimeAdmission;
  readonly streams?: Pick<SessionStreamHub, "openIngest">;
};

/**
 * Why the entry cannot run a Session now, the reason a new Session would
 * fail with: the step that signs the CLI in once it answered signed out, or
 * no usable approval. Undefined while it can.
 */
export const acpExecutorUnavailable =
  (entry: AcpEntry, input: Parameters<typeof requireUsableAcpSession>[1]) =>
  (): Effect.Effect<string | undefined> =>
    requireUsableAcpSession(
      entry,
      input,
    )("read").pipe(
      Effect.flip,
      Effect.map(({ message }) => message),
      Effect.option,
      Effect.map(Option.getOrUndefined),
    );

/**
 * The runtime of one ACP entry: one ACP session per durable Session. While
 * the CLI's last answer reports no sign-in, new Sessions fail with the step
 * that signs it in, until a launch finds it signed in again.
 */
export const makeAcpExecutorRuntime = (
  entry: AcpEntry,
  dependencies: AcpExecutorDependencies,
  {
    signedOut,
    ...options
  }: RuntimeOptions & { readonly signedOut: Ref.Ref<boolean> },
): Effect.Effect<ExecutorRuntimeService, never, Scope.Scope> =>
  makeConversationRuntimeService<ExecutorSessionActivationInput>(
    {
      executableVersion: `${entry.id}-acp`,
      openConversation: ({ activation, items }) =>
        openAcpConversation({
          activation,
          dependencies,
          entry,
          ...(items === undefined ? {} : { items }),
          signedIn: (signedIn) => Ref.set(signedOut, !signedIn),
        }),
      requireUsable: requireUsableAcpSession(entry, {
        ...(dependencies.platform === undefined
          ? {}
          : { platform: dependencies.platform }),
        resolveExecutable: dependencies.resolveExecutable,
        signedOut: Ref.get(signedOut),
      }),
      runtimeName: `${entry.id.replaceAll("-", "_")}_session`,
    },
    { ...options, requestIdFor: turnRequestId },
  );

/**
 * What every ACP entry runs: a turn, its cancel, a queue behind it, streamed
 * updates and permission requests for a person. `resume` and `steer` follow
 * the entry; without `steer` the registry takes interrupt-and-restart.
 */
export const acpCapabilities = (entry: AcpEntry) =>
  declareCapabilities({
    approvals: true,
    interrupt: true,
    queue: true,
    resume: entry.resume,
    steer: entry.steer !== undefined,
    streaming: true,
    turnStart: true,
  });

/**
 * An ACP entry's runtime with the registration the Node adds to its
 * registry, which reports the reason a new Session would fail.
 */
export const makeAcpExecutorRegistration = (
  entry: AcpEntry,
  dependencies: AcpExecutorDependencies,
  options: RuntimeOptions = {},
): Effect.Effect<ExecutorRegistration, never, Scope.Scope> =>
  Effect.gen(function* () {
    const signedOut = yield* Ref.make(false);
    return {
      capabilities: acpCapabilities(entry),
      id: entry.id,
      refreshAvailability: () => Ref.set(signedOut, false),
      runtime: yield* makeAcpExecutorRuntime(entry, dependencies, {
        ...options,
        signedOut,
      }),
      unavailable: acpExecutorUnavailable(entry, {
        ...(dependencies.platform === undefined
          ? {}
          : { platform: dependencies.platform }),
        resolveExecutable: dependencies.resolveExecutable,
        signedOut: Ref.get(signedOut),
      }),
    };
  });
