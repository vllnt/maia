import { createHash } from "node:crypto";

import {
  type ConnectionDetectResult,
  type ConnectionExecutor,
  type DetectedExecutor,
  EXECUTOR_IDS,
} from "@maiaos/protocol";
import {
  Cache,
  Data,
  Duration,
  Effect,
  FileSystem,
  Option,
  Ref,
  Semaphore,
  Stream,
} from "effect";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import {
  type Context,
  locate,
  onNodePath,
  type Run,
  run,
  type Search,
  SYSTEM_DIRECTORIES,
} from "./cli-access.js";
import { parseVersion } from "./parse/index.js";
import {
  codexVersionAt,
  type DetectOptions,
  detectWith,
  type VendorCliProbe,
} from "./probe.js";

export { locateVendorCli } from "./cli-access.js";
export type { DetectOptions, VendorCliProbe } from "./probe.js";

export type VendorCliService = {
  /**
   * The version on the line `--version` of the Codex at `path` prints for
   * itself, read as `detect` reads Codex's; none when it hangs past the
   * deadline, fails or prints no such line.
   */
  readonly codexVersion: (path: string) => Effect.Effect<Option.Option<string>>;
  /**
   * Never fails: a missing, hanging or unreadable CLI reads as missing or
   * unknown. The service reads at most two executors at once, across requests,
   * and calls that overlap with the same arguments share one read.
   */
  readonly detect: (
    executor: ConnectionExecutor,
    options?: DetectOptions,
  ) => Effect.Effect<VendorCliProbe>;
  /** Where the Node finds `pi`, without running it; never fails, like `detect`. */
  readonly locatePi: () => Effect.Effect<DetectedExecutor["binary"]>;
  /**
   * The SHA-256 of the file a path runs, as an approval records it; cached
   * by file identity, so the service reads an unchanged binary once. None when
   * it cannot read the file.
   */
  /** The maia a Session runs; never fails, like `detect`. */
  readonly sessionCli: () => Effect.Effect<SessionCli>;
  readonly sha256: (path: string) => Effect.Effect<Option.Option<string>>;
};

export type SessionCli = NonNullable<ConnectionDetectResult["sessionCli"]>;

export type VendorCliInput = {
  /** The `-c` overrides every Codex worker launches with to cut its prompt (D-105). */
  readonly codexWorkerPromptArguments: readonly string[];
  /** The Node's own environment; the CLI gets `HOME`, `LANG`, `LC_ALL`, `PATH` and `USER` from it. */
  readonly environment: Readonly<Record<string, string | undefined>>;
  /** The Node's own version, which the maia a Session runs must print. */
  readonly maiaVersion: string;
  /** Searched after the home ones; the default is where system package managers put the CLIs. */
  readonly systemDirectories?: readonly string[];
  /** Per command; the default keeps a whole detect under the Node API deadline. */
  readonly timeout?: Duration.Input;
};

/**
 * The variables a Session inherits (`harness/<vendor>/session-launch.ts`)
 * and no vendor root: `CODEX_HOME` and `CLAUDE_CONFIG_DIR` stay unset, so
 * each CLI reports its system-default login as a Session would see it.
 */
const INHERITED_KEYS = ["HOME", "LANG", "LC_ALL", "PATH", "USER"] as const;
const DEFAULT_TIMEOUT = Duration.seconds(3);
/** One digest per installed binary path; eight cover renames. */
const MAX_DIGESTS = 8;
/** Two executors, each read with or without `versionOnly` and `workerPrompt`. */
const MAX_PROBES = 8;

/** What a `detect` call reads; calls that read alike share one probe. */
class Detection extends Data.Class<{
  readonly executor: ConnectionExecutor;
  readonly versionOnly: boolean;
  readonly workerPrompt: boolean;
}> {}

/**
 * Reads each executor through `read` once for calls that overlap, and gives
 * each the result. The read ends with its answer: nothing stays cached, so
 * the next call probes again and a sign-in that changed shows at once. The
 * read goes on while any caller waits, so one caller leaving does not fail
 * the others.
 */
const coalesced = (
  read: ReturnType<Semaphore.Semaphore["withPermits"]>,
  detect: ReturnType<typeof detectWith>,
) =>
  Effect.map(
    Cache.make({
      capacity: MAX_PROBES,
      lookup: ({ executor, versionOnly, workerPrompt }: Detection) =>
        read(detect(executor, { versionOnly, workerPrompt })),
      timeToLive: Duration.zero,
    }),
    (probes): VendorCliService["detect"] =>
      (executor, options) =>
        Cache.get(
          probes,
          new Detection({
            executor,
            versionOnly: options?.versionOnly === true,
            workerPrompt: options?.workerPrompt !== false,
          }),
        ),
  );

/** What `maia --version` at `path` says against the Node's own version. */
const sessionCliState = (
  path: string,
  nodeVersion: string,
  result: Option.Option<Run>,
): SessionCli => {
  if (Option.isNone(result) || result.value.exitCode !== 0)
    return { path, state: "broken" };
  const version = parseVersion(result.value.stdout);
  if (version === nodeVersion) return { path, state: "ok" };
  return {
    nodeVersion,
    path,
    state: "mismatched",
    ...(version === undefined ? {} : { version }),
  };
};

/**
 * The first maia on the Node's PATH, the one a Session's shell runs, and
 * whether `maia --version` with a Session's variables succeeds and prints
 * the Node's own version.
 */
const sessionCliWith = (context: Context, nodeVersion: string) =>
  Effect.fn("VendorCli.sessionCli")(function* () {
    const found = yield* onNodePath(context, "maia");
    if (Option.isNone(found)) return { state: "missing" } satisfies SessionCli;
    return sessionCliState(
      found.value,
      nodeVersion,
      yield* run(context, found.value, ["--version"]),
    );
  });

export const inheritedEnvironment = (
  environment: VendorCliInput["environment"],
): Readonly<Record<string, string>> =>
  Object.fromEntries(
    INHERITED_KEYS.flatMap((key) => {
      const value = environment[key];
      return value === undefined ? [] : [[key, value] as const];
    }),
  );

type CachedDigest = { readonly key: string; readonly sha256: string };

/** Hashes the file a path runs (symbolic links followed), streaming it. */
const hashFile = (context: Context, path: string) =>
  context.fileSystem.stream(path).pipe(
    Stream.runFold(
      () => createHash("sha256"),
      (hash, chunk: Uint8Array) => hash.update(chunk),
    ),
    Effect.map((hash) => hash.digest("hex")),
  );

const sha256With =
  (context: Context, cache: Ref.Ref<ReadonlyMap<string, CachedDigest>>) =>
  (path: string): Effect.Effect<Option.Option<string>> =>
    Effect.gen(function* () {
      const info = yield* context.fileSystem.stat(path);
      const key = [
        Option.getOrElse(info.ino, () => -1),
        info.dev,
        String(info.size),
        Option.match(info.mtime, {
          onNone: () => "",
          onSome: (date) => date.toISOString(),
        }),
      ].join(":");
      const cached = (yield* Ref.get(cache)).get(path);
      if (cached?.key === key) return Option.some(cached.sha256);
      const sha256 = yield* hashFile(context, path);
      const entry: readonly [string, CachedDigest] = [path, { key, sha256 }];
      yield* Ref.update(
        cache,
        (current) => new Map([...current, entry].slice(-MAX_DIGESTS)),
      );
      return Option.some(sha256);
    }).pipe(Effect.orElseSucceed(() => Option.none<string>()));

const locatePiWith = (context: Search) => () =>
  Effect.map(
    locate(context, EXECUTOR_IDS.pi),
    Option.match({
      onNone: (): DetectedExecutor["binary"] => ({ found: false }),
      onSome: (found): DetectedExecutor["binary"] => ({
        found: true,
        ...found,
      }),
    }),
  );

export const makeVendorCliService = (
  input: VendorCliInput,
): Effect.Effect<
  VendorCliService,
  never,
  ChildProcessSpawner | FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const home = input.environment.HOME;
    const context: Context = {
      codexWorkerPromptArguments: input.codexWorkerPromptArguments,
      environment: inheritedEnvironment(input.environment),
      fileSystem: yield* FileSystem.FileSystem,
      ...(home === undefined || home === "" ? {} : { home }),
      path: input.environment.PATH ?? "",
      spawner: yield* ChildProcessSpawner,
      systemDirectories: input.systemDirectories ?? SYSTEM_DIRECTORIES,
      timeout: input.timeout ?? DEFAULT_TIMEOUT,
    };
    const read = (yield* Semaphore.make(2)).withPermits(1);
    const cache = yield* Ref.make<ReadonlyMap<string, CachedDigest>>(new Map());
    return {
      codexVersion: (path) => read(codexVersionAt(context, path)),
      detect: yield* coalesced(read, detectWith(context)),
      locatePi: locatePiWith(context),
      sessionCli: () => read(sessionCliWith(context, input.maiaVersion)()),
      sha256: sha256With(context, cache),
    };
  });
