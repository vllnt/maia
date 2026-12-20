import { type ChildProcessByStdio, execFile, spawn } from "node:child_process";
import { lstat } from "node:fs/promises";
import type { Readable, Writable } from "node:stream";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodeStream from "@effect/platform-node-shared/NodeStream";
import { Effect, FileSystem, type Scope } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";
import {
  DARWIN_SEATBELT_OWNERS,
  type ProcessLaunchAuthorization,
  type ProcessResourceLaunchRequest,
  type ProcessTreeContainment,
  type RegisteredProcessResourceLaunchRequest,
} from "../contract/index.js";
import {
  consumeInvocationAttachmentNativeLease,
  type DarwinVouchedAdapter,
  type DarwinVouchedTargetExpectation,
  type InvocationAttachmentNativeLease,
  managedPiVouchTarget,
  openDarwinVouchedTarget,
  skillsVouchTarget,
  soleManagedPiAuthorization,
  vendorLaunchAuthorization,
  vendorLaunchIntegrations,
} from "../launch/index.js";
import { linuxCgroupParentFromMembership } from "../tree/index.js";

import {
  nativeHostPlatformForTarget,
  type NativeProcessHostArtifactLease,
} from "./artifact/index.js";
import type {
  NativeProcessHostBootstrap,
  NativeProcessHostHelperExit,
  NativeProcessHostTransport,
} from "./bootstrap.js";
import { joinHelperCgroup } from "./cgroup-delegation.js";

type PosixHelper = ChildProcessByStdio<Writable, Readable, null>;

export type PosixNativeProcessHostOptions = {
  readonly targets: readonly DarwinVouchedTargetExpectation[];
};

const bootstrapError = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("transport_failed", message);

// Node Writable streams emit an `error` event and invoke the write callback.
// The callback below owns the typed transport failure; this
// listener prevents the duplicate EPIPE event from escaping Effect as an
// uncaught exception when the helper wins a shutdown race.
const observeHelperInputError = (): void => undefined;

/** macOS and Linux helpers share this bootstrap; the table names which apply. */
const requirePosixHost = (
  artifact: NativeProcessHostArtifactLease,
): Effect.Effect<void, NodeRuntimeError> =>
  nativeHostPlatformForTarget(artifact.targetTriple, {
    architecture: process.arch,
    platform: process.platform,
  })?.posixHelper === true
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "transport_failed",
          `The ${artifact.targetTriple} native process host is unavailable.`,
        ),
      );

const removeSpawnListeners = (
  child: PosixHelper,
  onError: () => void,
  onSpawn: () => void,
): void => {
  child.off("error", onError);
  child.off("spawn", onSpawn);
};

const killHelper = (child: PosixHelper): void => {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
  }
};

const verifyArtifactBinding = (
  artifact: NativeProcessHostArtifactLease,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.tryPromise({
    catch: () =>
      bootstrapError("The native process-host artifact identity changed."),
    try: async () => {
      const metadata = await lstat(artifact.path, { bigint: true });
      if (
        metadata.ctimeNs !== artifact.changedAtNanoseconds ||
        metadata.dev !== artifact.device ||
        metadata.ino !== artifact.inode ||
        metadata.mtimeNs !== artifact.modifiedAtNanoseconds ||
        metadata.size !== artifact.size
      ) {
        throw bootstrapError(
          "The native process-host artifact identity changed.",
        );
      }
    },
  });

/** What the helper's environment says about the tree it launches. */
type HelperLaunch = Pick<
  ProcessResourceLaunchRequest,
  "darwinSeatbelt" | "filesystem" | "readDenials"
> & {
  /** The launch's vendor authorization, when the approved binary runs. */
  readonly authorization?: ProcessLaunchAuthorization;
  readonly owner: Pick<ProcessResourceLaunchRequest["owner"], "kind">;
  /** The adapter of the vouched target the helper launches. */
  readonly target?: DarwinVouchedAdapter;
};

type SpawnHelperInput = {
  readonly artifact: NativeProcessHostArtifactLease;
  readonly attachmentDescriptor?: number;
  readonly detached: boolean;
  readonly launch: HelperLaunch;
  readonly targetDescriptor: number;
};

/** A Linux helper's read denials, one absolute path per line. */
export const PROCESS_HOST_READ_DENIALS_VARIABLE = "MAIA_PROCESS_HOST_DENY_READ";

/** A Linux helper's filesystem mode for a tree that runs its own sandbox. */
export const PROCESS_HOST_FILESYSTEM_VARIABLE = "MAIA_PROCESS_HOST_FILESYSTEM";

/**
 * Whether the tree runs its vendor's own filesystem sandbox, which Maia's
 * Landlock filesystem rules would break: bubblewrap must change the mount
 * topology, and Landlock forbids that in any domain that handles filesystem
 * access. That is a Codex Session running the approved Codex binary, a
 * coding Claude Code Session, which asks for the mode, running the approved
 * Claude binary, and a Project command, which asks for it, running the
 * bubblewrap the vouch policy admitted as root's. The Linux helper then keeps
 * Landlock's signal and socket scoping, the cgroup and seccomp; the Node
 * writes the read denials into the vendor's own settings, and bubblewrap's
 * write-protected view stands in for Landlock's write rules.
 */
const runsVendorSandbox = (launch: HelperLaunch): boolean => {
  if (launch.owner.kind === "codex-session")
    return launch.authorization?.codex !== undefined;
  if (launch.filesystem !== "vendor-sandbox") return false;
  return launch.owner.kind === "claude-code-session"
    ? launch.authorization?.claudeCode !== undefined
    : launch.owner.kind === "execution-command" &&
        launch.target === "bubblewrap";
};

/** A macOS helper's Seatbelt profile, which names its parameters alone. */
export const PROCESS_HOST_SEATBELT_PROFILE_VARIABLE =
  "MAIA_PROCESS_HOST_SEATBELT_PROFILE";

/** A macOS helper's Seatbelt parameters, one `KEY=path` per line. */
export const PROCESS_HOST_SEATBELT_PARAMETERS_VARIABLE =
  "MAIA_PROCESS_HOST_SEATBELT_PARAMETERS";

const darwinHelperEnvironment = ({
  darwinSeatbelt,
}: HelperLaunch): Readonly<Record<string, string>> =>
  darwinSeatbelt === undefined
    ? {}
    : {
        [PROCESS_HOST_SEATBELT_PARAMETERS_VARIABLE]: Object.entries(
          darwinSeatbelt.parameters,
        )
          .map(([key, path]) => `${key}=${path}`)
          .join("\n"),
        [PROCESS_HOST_SEATBELT_PROFILE_VARIABLE]: darwinSeatbelt.profile,
      };

/**
 * Helpers start with an empty environment. A Linux helper launching a
 * worker tree gets its read denials or, for a tree with its own sandbox, its
 * filesystem mode here, before the launch frame; a macOS helper launching an
 * ACP tree gets its Seatbelt profile and parameters.
 */
export const helperEnvironment = (
  artifact: Pick<NativeProcessHostArtifactLease, "targetTriple">,
  launch: HelperLaunch,
): Readonly<Record<string, string>> => {
  if (artifact.targetTriple.startsWith("darwin-"))
    return darwinHelperEnvironment(launch);
  if (!artifact.targetTriple.startsWith("linux-")) return {};
  const denials = launch.readDenials ?? [];
  return Object.fromEntries([
    ...(denials.length === 0
      ? []
      : [[PROCESS_HOST_READ_DENIALS_VARIABLE, denials.join("\n")] as const]),
    ...(runsVendorSandbox(launch)
      ? [[PROCESS_HOST_FILESYSTEM_VARIABLE, "vendor-sandbox"] as const]
      : []),
  ]);
};

const spawnChild = (input: SpawnHelperInput): PosixHelper =>
  spawn(input.artifact.path, [], {
    detached: input.detached,
    env: helperEnvironment(input.artifact, input.launch),
    shell: false,
    stdio: [
      "pipe",
      "pipe",
      "ignore",
      input.artifact.descriptor,
      input.targetDescriptor,
      input.attachmentDescriptor ?? "ignore",
    ],
  }) as PosixHelper;

const spawnHelper = (
  input: SpawnHelperInput,
): Effect.Effect<PosixHelper, NodeRuntimeError> =>
  Effect.callback((resume) => {
    const child = spawnChild(input);
    child.stdin.on("error", observeHelperInputError);
    const onError = (): void => {
      removeSpawnListeners(child, onError, onSpawn);
      resume(
        Effect.fail(bootstrapError("The native process host failed to start.")),
      );
    };
    const onSpawn = (): void => {
      removeSpawnListeners(child, onError, onSpawn);
      resume(Effect.succeed(child));
    };
    child.once("error", onError);
    child.once("spawn", onSpawn);
    return Effect.sync(() => {
      removeSpawnListeners(child, onError, onSpawn);
      killHelper(child);
    });
  });

const helperExit = (
  child: PosixHelper,
): Effect.Effect<NativeProcessHostHelperExit, NodeRuntimeError> =>
  Effect.callback((resume) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resume(
        Effect.succeed({ code: child.exitCode, signal: child.signalCode }),
      );
      return;
    }
    const onError = (): void => {
      child.off("error", onError);
      child.off("exit", onExit);
      resume(Effect.fail(bootstrapError("The native process host failed.")));
    };
    const onExit = (code: null | number, signal: null | string): void => {
      child.off("error", onError);
      child.off("exit", onExit);
      resume(Effect.succeed({ code, signal }));
    };
    child.once("error", onError);
    child.once("exit", onExit);
    return Effect.sync(() => {
      child.off("error", onError);
      child.off("exit", onExit);
    });
  });

const writeHelper = (
  child: PosixHelper,
  bytes: Uint8Array,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.callback((resume) => {
    child.stdin.write(Buffer.from(bytes), (error) => {
      resume(
        error === null || error === undefined
          ? Effect.void
          : Effect.fail(bootstrapError("The process-host write failed.")),
      );
    });
  });

type ListenerResume = (effect: Effect.Effect<void, NodeRuntimeError>) => void;

class SerializedHelperListener {
  readonly #accept: (chunk: Uint8Array) => void;
  readonly #child: PosixHelper;
  #listening = true;
  readonly #resume: ListenerResume;

  constructor(
    child: PosixHelper,
    accept: (chunk: Uint8Array) => void,
    resume: ListenerResume,
  ) {
    this.#accept = accept;
    this.#child = child;
    this.#resume = resume;
  }

  start(): void {
    this.#child.stdout.on("data", this.#onData);
    this.#child.stdout.once("end", this.#onEnd);
    this.#child.stdout.once("error", this.#onError);
    if (this.#child.stdout.readableEnded) this.#onEnd();
  }

  stop(): void {
    this.#listening = false;
    this.#child.stdout.off("data", this.#onData);
    this.#child.stdout.off("end", this.#onEnd);
    this.#child.stdout.off("error", this.#onError);
  }

  readonly #onData = (chunk: Buffer): void => {
    try {
      this.#accept(chunk);
    } catch (error) {
      this.#complete(
        Effect.fail(
          asNodeRuntimeError(
            error,
            "transport_failed",
            "The process-host output failed validation.",
          ),
        ),
      );
    }
  };

  readonly #onEnd = (): void => {
    this.#complete(Effect.void);
  };

  readonly #onError = (error: unknown): void => {
    this.#complete(
      Effect.fail(
        asNodeRuntimeError(
          error,
          "transport_failed",
          "The process-host output failed.",
        ),
      ),
    );
  };

  #complete(effect: Effect.Effect<void, NodeRuntimeError>): void {
    if (!this.#listening) return;
    this.stop();
    this.#resume(effect);
  }
}

const listenHelper = (
  child: PosixHelper,
  accept: (chunk: Uint8Array) => void,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.callback((resume) => {
    const listener = new SerializedHelperListener(child, accept, resume);
    listener.start();
    return Effect.sync(() => {
      listener.stop();
    });
  });

/**
 * The helper's cgroup membership: the subgroup it joined (`joinHelperCgroup`
 * checked that), or else the Node's own, which it inherits. The Node reads its
 * own membership, because a host that mounts `/proc` with `hidepid` hides the
 * non-dumpable helper's entry from it.
 */
const helperMembership = (placement: string | undefined) =>
  placement === undefined
    ? FileSystem.FileSystem.use((fileSystem) =>
        fileSystem.readFileString("/proc/self/cgroup"),
      )
    : Effect.succeed(`0::${placement}\n`);

/** The Linux helper creates its trees beside its own cgroup. */
export const linuxHelperContainment = (
  placement?: string,
): Effect.Effect<
  ProcessTreeContainment | undefined,
  never,
  FileSystem.FileSystem
> =>
  helperMembership(placement).pipe(
    Effect.map((membership) => {
      const path = linuxCgroupParentFromMembership(membership);
      return path === undefined
        ? undefined
        : { kind: "linux_cgroup_parent" as const, path };
    }),
    Effect.tap((containment) =>
      containment === undefined
        ? Effect.logWarning(
            "maia.node.process_host.containment_unrecorded: the cgroup membership has no usable parent",
          )
        : Effect.void,
    ),
    Effect.catch(() =>
      Effect.logWarning(
        "maia.node.process_host.containment_unrecorded: the cgroup membership is unreadable",
      ).pipe(Effect.as(void 0)),
    ),
  );

/**
 * The macOS helper leads its own process group and spawns an ordinary target
 * into it; a terminal target gets a group of its own, so it records nothing.
 */
const helperContainment = (
  child: PosixHelper,
  input: VouchedHelperInput,
): Effect.Effect<ProcessTreeContainment | undefined> => {
  const processId = child.pid;
  if (processId === undefined) return Effect.succeed(void 0);
  if (input.artifact.targetTriple.startsWith("linux-"))
    return linuxHelperContainment(input.placement).pipe(
      Effect.provide(NodeFileSystem.layer),
    );
  return Effect.succeed(
    input.artifact.targetTriple === "darwin-arm64" &&
      input.request.owner.kind !== "interactive-terminal"
      ? { kind: "darwin_process_group", processGroupId: processId }
      : void 0,
  );
};

/** Whether the scope that releases the helper leaves it running. */
type HelperKeep = { kept: boolean };

const helperTransport = (
  child: PosixHelper,
  input: VouchedHelperInput,
  keep: HelperKeep,
): NativeProcessHostTransport => ({
  abortHelper: Effect.sync(() => {
    killHelper(child);
  }),
  closeInput: Effect.sync(() => {
    if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end();
  }),
  containment: helperContainment(child, input),
  exit: helperExit(child),
  keep: Effect.sync(() => {
    keep.kept = true;
  }),
  listenSerialized: (accept) => listenHelper(child, accept),
  read: NodeStream.fromReadable({
    evaluate: () => child.stdout,
    onError: (error) =>
      asNodeRuntimeError(
        error,
        "transport_failed",
        "The process-host output failed.",
      ),
  }),
  write: (bytes) => writeHelper(child, bytes),
});

/** The vouch target of the one vendor authorization this launch carries. */
const vendorLaunchTarget = (
  authorization?: ProcessLaunchAuthorization,
): DarwinVouchedTargetExpectation | undefined => {
  const integration = vendorLaunchIntegrations.find(
    (candidate) =>
      vendorLaunchAuthorization(authorization, candidate)?.vouchTarget
        .adapter === candidate,
  );
  return integration === undefined
    ? undefined
    : vendorLaunchAuthorization(authorization, integration)?.vouchTarget;
};

const piRpcLaunchTarget = (
  authorization?: ProcessLaunchAuthorization,
): DarwinVouchedTargetExpectation | undefined => {
  const piRpc = authorization?.piRpc;
  if (piRpc === undefined) return;
  return {
    adapter: "pi-rpc",
    adapterVersion: piRpc.policy.adapterVersion,
    conversationPolicyRevision: piRpc.policy.conversationPolicyRevision,
    executablePath: piRpc.artifact.interpreterPath,
    ownerKinds: ["pi-rpc-probe", "pi-rpc-session"],
    sandboxPolicyRevision: piRpc.policy.conversationPolicyRevision,
    sha256: piRpc.artifact.interpreterSha256,
    vouchPolicyRevision: piRpc.policy.vouchPolicyRevision,
  };
};

const skillsLaunchTarget = (
  authorization?: ProcessLaunchAuthorization,
): DarwinVouchedTargetExpectation | undefined =>
  authorization?.skills === undefined
    ? undefined
    : skillsVouchTarget(authorization.skills.artifact);

/** A managed Pi launch's target, when managed Pi is its sole authority. */
const managedPiLaunchTarget = (
  authorization?: ProcessLaunchAuthorization,
): DarwinVouchedTargetExpectation | undefined => {
  const managedPi = soleManagedPiAuthorization(authorization);
  return managedPi === undefined
    ? undefined
    : managedPiVouchTarget(managedPi.artifact);
};

/** The targets a launch may open: its authorization's one, or the host's own. */
export const resolvedTargets = (
  authorization: ProcessLaunchAuthorization | undefined,
  options: PosixNativeProcessHostOptions,
): readonly DarwinVouchedTargetExpectation[] => {
  const target =
    vendorLaunchTarget(authorization) ??
    piRpcLaunchTarget(authorization) ??
    skillsLaunchTarget(authorization) ??
    managedPiLaunchTarget(authorization);
  return target === undefined ? options.targets : Object.freeze([target]);
};

type VouchedHelperInput = {
  readonly artifact: NativeProcessHostArtifactLease;
  readonly authorization?: ProcessLaunchAuthorization;
  readonly options: PosixNativeProcessHostOptions;
  /** The cgroup the helper joins before the Node sends it a frame. */
  readonly placement?: string;
  readonly request: RegisteredProcessResourceLaunchRequest;
};

const consumeAttachmentLease = (
  input: VouchedHelperInput,
): Effect.Effect<
  InvocationAttachmentNativeLease | undefined,
  NodeRuntimeError
> =>
  input.authorization?.invocationAttachment === undefined
    ? Effect.succeed(void 0)
    : consumeInvocationAttachmentNativeLease(
        input.authorization.invocationAttachment,
        input.request.owner,
      );

/** What the helper's environment takes from a vouched launch. */
const helperLaunch = (input: VouchedHelperInput): HelperLaunch => ({
  ...(input.authorization === undefined
    ? {}
    : { authorization: input.authorization }),
  ...(input.request.darwinSeatbelt === undefined
    ? {}
    : { darwinSeatbelt: input.request.darwinSeatbelt }),
  ...(input.request.filesystem === undefined
    ? {}
    : { filesystem: input.request.filesystem }),
  owner: input.request.owner,
  ...(input.request.readDenials === undefined
    ? {}
    : { readDenials: input.request.readDenials }),
});

const spawnVouchedHelper = (input: VouchedHelperInput) =>
  Effect.scoped(
    Effect.gen(function* () {
      const attachment = yield* consumeAttachmentLease(input);
      const target = yield* openDarwinVouchedTarget(
        input.request,
        resolvedTargets(input.authorization, input.options),
      );
      const spawn = spawnHelper({
        artifact: input.artifact,
        ...(attachment === undefined
          ? {}
          : { attachmentDescriptor: attachment.descriptor }),
        detached: input.request.owner.kind === "interactive-terminal",
        launch: { ...helperLaunch(input), target: target.adapter },
        targetDescriptor: target.descriptor,
      });
      return yield* attachment === undefined
        ? spawn
        : spawn.pipe(Effect.ensuring(Effect.ignore(attachment.close)));
    }),
  );

/** An ACP tree on macOS runs under its Seatbelt profile or never starts. */
export const requireDarwinSeatbelt = (
  artifact: Pick<NativeProcessHostArtifactLease, "targetTriple">,
  request: Pick<HelperLaunch, "darwinSeatbelt" | "owner">,
): Effect.Effect<void, NodeRuntimeError> =>
  artifact.targetTriple.startsWith("darwin-") &&
  DARWIN_SEATBELT_OWNERS.has(request.owner.kind) &&
  request.darwinSeatbelt === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "An ACP tree on macOS needs its Seatbelt profile, so Maia does not start it.",
        ),
      )
    : Effect.void;

const openHelper = Effect.fnUntraced(function* (
  input: VouchedHelperInput,
): Effect.fn.Return<NativeProcessHostTransport, NodeRuntimeError, Scope.Scope> {
  yield* requirePosixHost(input.artifact);
  yield* requireDarwinSeatbelt(input.artifact, input.request);
  const keep: HelperKeep = { kept: false };
  const child = yield* Effect.acquireRelease(
    spawnVouchedHelper(input),
    (helper) =>
      Effect.sync(() => {
        helper.stdin.destroy();
        helper.stdout.destroy();
        if (keep.kept) helper.unref();
        else killHelper(helper);
      }),
  );
  yield* verifyArtifactBinding(input.artifact);
  if (input.placement !== undefined) {
    yield* joinHelperCgroup(child.pid, input.placement).pipe(
      Effect.provide(NodeFileSystem.layer),
    );
  }
  return helperTransport(child, input, keep);
});

export const makePosixNativeProcessHostBootstrap = (
  options: PosixNativeProcessHostOptions,
): NativeProcessHostBootstrap => ({
  open: (artifact, request, launch) =>
    openHelper({
      artifact,
      authorization: launch?.authorization,
      options,
      placement: launch?.placement,
      request,
    }),
});

/** Kernel ABI numbers are short; a longer answer is not the helper's. */
const LANDLOCK_PROBE_MAXIMUM_BYTES = 16;
/** A one-syscall helper needs far less; this stays well inside the SDK's 5 s request deadline. */
const LANDLOCK_PROBE_TIMEOUT_MILLISECONDS = 2000;

/** Names why an `execFile` probe failed: a timeout, an overflow or an exit. */
const probeFailure = (error: Error & { code?: unknown; killed?: boolean }) => {
  if (error.killed === true) return "it timed out";
  if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
    return "its output was too long";
  }
  return `it ended with ${String(error.code ?? error.message)}`;
};

const runLandlockProbe =
  (path: string, timeoutMilliseconds: number) =>
  (resume: (effect: Effect.Effect<string, NodeRuntimeError>) => void) => {
    const child = execFile(
      path,
      ["--landlock-abi"],
      {
        encoding: "utf8",
        env: {},
        killSignal: "SIGKILL",
        maxBuffer: LANDLOCK_PROBE_MAXIMUM_BYTES,
        shell: false,
        timeout: timeoutMilliseconds,
      },
      (error, stdout) => {
        resume(
          error === null
            ? Effect.succeed(stdout)
            : Effect.fail(
                bootstrapError(
                  `The Landlock ABI probe failed: ${probeFailure(error)}.`,
                ),
              ),
        );
      },
    );
    return Effect.sync(() => child.kill("SIGKILL"));
  };

/**
 * What the verified Linux helper prints for `--landlock-abi`: the kernel's
 * Landlock ABI. The helper answers before any host setup, so nothing launches.
 */
export const probeHelperLandlockAbi = (
  artifact: NativeProcessHostArtifactLease,
  timeoutMilliseconds = LANDLOCK_PROBE_TIMEOUT_MILLISECONDS,
): Effect.Effect<string, NodeRuntimeError> =>
  verifyArtifactBinding(artifact).pipe(
    Effect.andThen(
      Effect.callback<string, NodeRuntimeError>(
        runLandlockProbe(artifact.path, timeoutMilliseconds),
      ),
    ),
    Effect.tap(() => verifyArtifactBinding(artifact)),
  );
