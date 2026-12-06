import { delimiter, isAbsolute, join } from "node:path";

import {
  EXECUTOR_HOST_ERROR_CODES,
  EXECUTOR_IDS,
  type LocalNodeStatusResult,
} from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { VendorExecutorKind } from "../registry/index.js";

export type ExecutorHost = NonNullable<LocalNodeStatusResult["executorHost"]>;

/** Where the reader looks; tests point it at fixture files. */
export type ExecutorHostSources = {
  /** The Node's own PATH, which every vendor launch inherits; empty when unset. */
  readonly path: string;
  readonly profiles?: string;
  readonly restrictSysctl?: string;
};

const RESTRICT_SYSCTL =
  "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";
const APPARMOR_PROFILES = "/sys/kernel/security/apparmor/policy/profiles";
/** Ubuntu's `bwrap-userns-restrict` loads both; a profile's folder is `<name>.<n>`. */
const BWRAP_PROFILE = /^bwrap\.\d+$/u;
const UNPRIVILEGED_BWRAP_PROFILE = /^unpriv_bwrap\.\d+$/u;

type FileSystemService = FileSystem.FileSystem;

/** The files the user-namespace reading takes; tests point them at fixtures. */
export type UserNamespaceSources = Pick<
  ExecutorHostSources,
  "profiles" | "restrictSysctl"
>;

/**
 * A relative or empty PATH entry would resolve inside the vendor's working
 * folder, the Session's worktree, so a program found there alone counts as
 * missing.
 */
const absoluteDirectories = (path: string): readonly string[] =>
  path.split(delimiter).filter((entry) => isAbsolute(entry));

const onPath = (
  fileSystem: FileSystemService,
  directories: readonly string[],
  name: string,
): Effect.Effect<"found" | "missing"> =>
  Effect.forEach(directories, (directory) =>
    fileSystem.stat(join(directory, name)).pipe(
      Effect.map((info) => info.type === "File" && (info.mode & 0o111) !== 0),
      Effect.orElseSucceed(() => false),
    ),
  ).pipe(Effect.map((hits) => (hits.includes(true) ? "found" : "missing")));

/**
 * The sysctl Ubuntu uses to withhold user namespaces from unconfined
 * programs, and which of its bubblewrap profiles the kernel holds: `bwrap`
 * lets bubblewrap create one, and an enforced `unpriv_bwrap` strips the
 * capabilities a nested one needs. A sysctl the Node cannot read counts as
 * a kernel without that restriction; the vendor's own sandbox still refuses
 * at launch, with its cause. A loaded profile whose mode the Node cannot read
 * counts as enforced, the mode the kernel loads it in.
 *
 * Observed on Ubuntu 26.04 (Linux 7.0): the sysctl at 1 with no `bwrap`
 * profile stops bubblewrap itself; an enforced `unpriv_bwrap`, at either
 * sysctl value, stops the nested namespace; the sysctl at 0 without it lets
 * both through. The sysctl at 1 with `bwrap` alone is an inference: programs
 * inside the sandbox have no profile that grants a namespace.
 */
const userNamespaces = Effect.fnUntraced(function* (
  fileSystem: FileSystemService,
  sources: UserNamespaceSources,
) {
  const restricted =
    (yield* fileSystem
      .readFileString(sources.restrictSysctl ?? RESTRICT_SYSCTL)
      .pipe(Effect.orElseSucceed(() => "0"))).trim() === "1";
  const profiles = sources.profiles ?? APPARMOR_PROFILES;
  const loaded = yield* fileSystem
    .readDirectory(profiles)
    .pipe(Effect.orElseSucceed((): readonly string[] => []));
  const unprivileged = loaded.find((entry) =>
    UNPRIVILEGED_BWRAP_PROFILE.test(entry),
  );
  const strips =
    unprivileged !== undefined &&
    (yield* fileSystem
      .readFileString(join(profiles, unprivileged, "mode"))
      .pipe(Effect.orElseSucceed(() => "enforce"))).trim() === "enforce";
  if (restricted && !loaded.some((entry) => BWRAP_PROFILE.test(entry)))
    return "restricted" as const;
  return restricted || strips ? ("no_nesting" as const) : ("allowed" as const);
});

/** Whether bubblewrap may create a user namespace here, and a nested one, read without running anything. */
export const readUserNamespaces = (
  fileSystem: FileSystemService,
  sources: UserNamespaceSources = {},
) => userNamespaces(fileSystem, sources);

/**
 * What a Linux host gives the vendors' own sandboxes, read without running
 * or writing anything, on every call.
 */
export const readExecutorHost = Effect.fn("ExecutorHost.read")(function* (
  sources: ExecutorHostSources,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const directories = absoluteDirectories(sources.path);
  return {
    bubblewrap: yield* onPath(fileSystem, directories, "bwrap"),
    socat: yield* onPath(fileSystem, directories, "socat"),
    userNamespaces: yield* userNamespaces(fileSystem, sources),
  } satisfies ExecutorHost;
});

const refusal = (
  code: (typeof EXECUTOR_HOST_ERROR_CODES)[keyof typeof EXECUTOR_HOST_ERROR_CODES],
  message: string,
): NodeRuntimeError =>
  makeNodeRuntimeError(
    code,
    `${message} The owner applies the fix; Maia never changes the host. 'maia status' lists every prerequisite.`,
  );

const missingProgram = (who: string, program: "bwrap" | "socat") =>
  refusal(
    program === "bwrap"
      ? EXECUTOR_HOST_ERROR_CODES.bubblewrap
      : EXECUTOR_HOST_ERROR_CODES.socat,
    `${who} on this Linux Node need ${program === "bwrap" ? "bubblewrap" : "socat"}, and no ${program} is on the Node's PATH: install the ${program === "bwrap" ? "bubblewrap" : "socat"} package, then retry.`,
  );

/**
 * Why this host cannot run the executor's own sandbox at this access, or
 * nothing: Codex confines every command with bubblewrap, and a coding
 * Claude Code Session's Bash sandbox also needs socat and nested user
 * namespaces. A reading Claude Code Session runs no sandbox.
 */
export const executorHostRefusal = (
  host: ExecutorHost | undefined,
  executor: VendorExecutorKind,
  access: "read" | "write",
): NodeRuntimeError | undefined => {
  if (host === undefined) return undefined;
  if (executor === EXECUTOR_IDS.codex) {
    if (host.bubblewrap === "missing")
      return missingProgram("Codex Sessions", "bwrap");
    return host.userNamespaces === "restricted"
      ? refusal(
          EXECUTOR_HOST_ERROR_CODES.userNamespaces,
          "Codex Sessions on this Linux Node need user namespaces for bubblewrap, and kernel.apparmor_restrict_unprivileged_userns is 1 with no AppArmor profile for bwrap loaded: set that sysctl to 0, or load the bwrap-userns-restrict profile.",
        )
      : undefined;
  }
  if (access === "read") return undefined;
  const who = "Coding Claude Code Sessions";
  if (host.bubblewrap === "missing") return missingProgram(who, "bwrap");
  if (host.socat === "missing") return missingProgram(who, "socat");
  return host.userNamespaces === "allowed"
    ? undefined
    : refusal(
        EXECUTOR_HOST_ERROR_CODES.userNamespaces,
        `${who} on this Linux Node need nested user namespaces with capabilities for their Bash sandbox: set kernel.apparmor_restrict_unprivileged_userns to 0 and stop enforcing the unpriv_bwrap AppArmor profile (bwrap-userns-restrict).`,
      );
};

/** Fails with the refusal, when this host has one for the executor at this access. */
export const requireExecutorHost = (
  host: Effect.Effect<ExecutorHost | undefined> | undefined,
  executor: VendorExecutorKind,
  access: "read" | "write",
): Effect.Effect<void, NodeRuntimeError> =>
  (host ?? Effect.undefined).pipe(
    Effect.flatMap((value) => {
      const refused = executorHostRefusal(value, executor, access);
      return refused === undefined ? Effect.void : Effect.fail(refused);
    }),
  );
