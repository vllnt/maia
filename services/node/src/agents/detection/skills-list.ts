import { dirname, isAbsolute, join, relative, sep } from "node:path";

import { EXECUTOR_IDS, type VendorExecutorId } from "@maiaos/protocol";
import type { Scope } from "effect";
import {
  Duration,
  Effect,
  FileSystem,
  Option,
  Ref,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import {
  hasAuthorizedSpawn,
  insideDirectory,
  inspectSkillsPackage,
  type ManagedProcess,
  processResourceManagerAuthorizedSpawn,
  type ProcessResourceManagerService,
  type ResolvedSkillsPackage,
  SharedReadDenialError,
  SKILLS_LISTING_ARGUMENTS,
  SKILLS_LISTING_FIXED_ENVIRONMENT,
  SKILLS_LISTING_INHERITED_KEYS,
} from "../../runtime/process/resource/index.js";

export type SkillsHarness = VendorExecutorId;
export type SkillsReason =
  "failed" | "invalid_output" | "output_too_large" | "timeout" | "unsupported";

/** A folder that holds an installed Skill, as the pinned CLI lists it. */
export type SkillFolder = {
  readonly harness: SkillsHarness;
  /** `~/...`, relative to the user's real home. */
  readonly path: string;
};
/**
 * The helper refused the read because Maia's protected data lies below a
 * shared sticky folder; `folder` names it when the helper did.
 */
export type SharedAncestorRefusal = {
  readonly folder?: string;
  readonly reason: "read_denial_shared_ancestor";
  readonly status: "unavailable";
};
export type SkillsReading =
  | SharedAncestorRefusal
  | { readonly folders: readonly SkillFolder[]; readonly status: "ok" }
  | { readonly reason: SkillsReason; readonly status: "unavailable" };

export type SkillsListService = {
  /** Never fails. Reads the user's Skills with the CLI bundled in the Node. */
  readonly list: () => Effect.Effect<SkillsReading>;
};

export type SkillsListInput = {
  readonly environment: Readonly<Record<string, string | undefined>>;
  /** Where the bundled package resolves from; tests point it at a stand-in install. */
  readonly fromUrl?: string;
  readonly manager: ProcessResourceManagerService;
  /** Tests set it; the listing runs under hard containment on Linux alone. */
  readonly platform?: NodeJS.Platform;
  /** Paths the CLI's tree cannot read (Landlock); the same ones the vendor executors get. */
  readonly readDenials?: readonly string[];
  /** The SDK's transport gives up after 5 s; the run is local, so 4 s leaves room for the rest of the answer. */
  readonly timeout?: Duration.Input;
  /** Tests shorten it; the background package check gives up after 30 s and leaves the memo cold. */
  readonly warmUpTimeout?: Duration.Input;
};

/**
 * One deadline covers the whole read: the package check, the launch recheck, the
 * CLI and the folder pass. The SDK gives up at 5 s, so 4 s leaves room for the
 * answer. Measured on a loaded build host: the first read's package check
 * takes 1.7 to 1.9 s, about 0.6 s of it hashing the interpreter.
 */
const DEFAULT_TIMEOUT = Duration.seconds(4);
/** A hung file-system call must not hold the one read permit for good. */
const DEFAULT_WARM_UP_TIMEOUT = Duration.seconds(30);
/**
 * The stream bound the manager requires. The pinned CLI stops at 64 KiB through
 * a pipe, so this ceiling guards against a different CLI, never a normal run.
 */
export const MAX_OUTPUT_BYTES = 256 * 1024;
/** The protocol caps a harness at 8 folders, each path at 1 to 512 characters. */
const MAX_FOLDERS = 8;
const MAX_PATH_LENGTH = 512;

const AGENT_HARNESS: ReadonlyMap<string, SkillsHarness> = new Map([
  ["Claude Code", EXECUTOR_IDS.claudeCode],
  ["Codex", EXECUTOR_IDS.codex],
]);

const AGENT_HARNESS_NAMES = [...AGENT_HARNESS.values()];

const entriesSchema = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      agents: Schema.Array(Schema.String),
      path: Schema.String,
    }),
  ),
);

type Context = {
  /** Inspects on the first Linux read; Option.none when the package fails the check. */
  readonly artifact: Effect.Effect<Option.Option<ResolvedSkillsPackage>>;
  readonly crypto: SecureRandom.SecureRandom["Service"];
  readonly environment: Readonly<Record<string, string>>;
  /** Set once a tree the manager could not confirm gone exists; the listing then stops starting the CLI. */
  readonly fenced: Ref.Ref<boolean>;
  readonly fileSystem: FileSystem.FileSystem;
  readonly manager: ProcessResourceManagerService;
  readonly platform: NodeJS.Platform;
  readonly readDenials: readonly string[];
  /** Reads run one at a time; the wait counts toward the deadline. */
  readonly reads: Semaphore.Semaphore;
  readonly timeout: Duration.Input;
};
type Entry = { readonly agents: readonly string[]; readonly path: string };
type Output =
  | { readonly reason: SkillsReason }
  | { readonly refusal: SharedAncestorRefusal }
  | { readonly stdout: string };

const unavailable = (reason: SkillsReason): SkillsReading => ({
  reason,
  status: "unavailable",
});

const LISTING_LIMITS = {
  maximumCpuTimeMilliseconds: 3000,
  maximumMemoryBytes: 256 * 1024 * 1024,
  maximumProcessCount: 8,
  maximumWallTimeMilliseconds: 3000,
} as const;
const LISTING_STREAMS = {
  maximumDataChunkBytes: 16 * 1024,
  maximumPendingInputBytes: 1024,
  maximumPendingOutputBytes: MAX_OUTPUT_BYTES,
} as const;
/** Standard error drains and drops, up to this size. */
const MAX_ERROR_BYTES = 16 * 1024;

type Chunk = { readonly bytes: Uint8Array; readonly retain: boolean };
type Collected = {
  overflow: boolean;
  stderr: number;
  stdout: Buffer[];
  total: number;
};

/** Counts every byte of both streams. A pass over the cap marks overflow, keeps nothing more and ends the read. */
const account = (state: Collected, chunk: Chunk): void => {
  const total = state.total + chunk.bytes.byteLength;
  const stderr = state.stderr + (chunk.retain ? 0 : chunk.bytes.byteLength);
  if (total > MAX_OUTPUT_BYTES || stderr > MAX_ERROR_BYTES) {
    state.overflow = true;
    state.stdout = [];
    return;
  }
  state.total = total;
  state.stderr = stderr;
  if (chunk.retain) state.stdout.push(Buffer.from(chunk.bytes));
};

const collect = (process_: ManagedProcess) => {
  const state: Collected = { overflow: false, stderr: 0, stdout: [], total: 0 };
  return process_.standardOutput.pipe(
    Stream.map((bytes): Chunk => ({ bytes, retain: true })),
    Stream.merge(
      process_.standardError.pipe(
        Stream.map((bytes): Chunk => ({ bytes, retain: false })),
      ),
    ),
    Stream.tap((chunk) =>
      Effect.sync(() => {
        account(state, chunk);
      }),
    ),
    Stream.takeUntil(() => state.overflow),
    Stream.runDrain,
    Effect.as(state),
  );
};

/** Success needs a clean exit and a tree the manager confirms cleaned up. */
const observe = (process_: ManagedProcess, fenced: Ref.Ref<boolean>) =>
  Effect.gen(function* () {
    if (process_.control !== "process") return { reason: "failed" } as const;
    const collected = yield* collect(process_);
    // A flood ends the process now; a normal run waits for its own exit.
    const exit = collected.overflow ? undefined : yield* process_.exit;
    const cleanup = yield* process_.terminate;
    if (cleanup.state !== "clean") {
      yield* Ref.set(fenced, true);
      return { reason: "failed" } as const;
    }
    if (collected.overflow) return { reason: "output_too_large" } as const;
    if (exit === undefined) return { reason: "failed" } as const;
    return exit.state === "exited" && exit.code === 0 && exit.signal === null
      ? ({ stdout: Buffer.concat(collected.stdout).toString("utf8") } as const)
      : ({ reason: "failed" } as const);
  });

type Where = {
  readonly artifact: ResolvedSkillsPackage;
  readonly home: string;
};

const launchRequestFor = (context: Context, where: Where, commandId: string) =>
  ({
    arguments_: [where.artifact.entryPath, ...SKILLS_LISTING_ARGUMENTS],
    environment: context.environment,
    executable: where.artifact.interpreterPath,
    limits: LISTING_LIMITS,
    owner: { commandId: `skills_${commandId}`, kind: "skills-listing" },
    ...(context.readDenials.length === 0
      ? {}
      : { readDenials: context.readDenials }),
    standardInput: "ignore",
    streamLimits: LISTING_STREAMS,
    workingDirectory: where.home,
  }) as const;

/** The one place the CLI starts; the manager admits that one package and no other. */
const run = (
  context: Context,
  where: Where,
  started: Ref.Ref<Option.Option<ManagedProcess>>,
) =>
  Effect.gen(function* () {
    const { artifact } = where;
    const manager = context.manager;
    const commandId = yield* context.crypto.uuidV4();
    if (!hasAuthorizedSpawn(manager)) return { reason: "failed" } as const;
    const launchRequest = launchRequestFor(context, where, commandId);
    const process_ = yield* manager[processResourceManagerAuthorizedSpawn](
      launchRequest,
      { skills: { artifact, launchRequest } },
    );
    yield* Ref.set(started, Option.some(process_));
    // A failure after the start, such as the host failing its protocol, fences the tree.
    return yield* observe(process_, context.fenced).pipe(
      Effect.tapError(() => Ref.set(context.fenced, true)),
    );
  }).pipe(Effect.scoped);

/** After any end of the run, a tree the manager reports as unknown stops further starts. */
const fenceIfUnknown = (
  fenced: Ref.Ref<boolean>,
  started: Ref.Ref<Option.Option<ManagedProcess>>,
) =>
  Effect.gen(function* () {
    const process_ = yield* Ref.get(started);
    if (Option.isNone(process_)) return;
    const snapshot = yield* process_.value.latestSnapshot;
    if (snapshot.cleanup.state === "cleanup_unknown") {
      yield* Ref.set(fenced, true);
    }
  });

/** A refusal that names Maia's data below a shared folder keeps that folder; any other failure reads as `failed`. */
const failedOutput = (error: unknown): Output =>
  error instanceof SharedReadDenialError
    ? {
        refusal: {
          ...(error.folder === "" || error.folder.length > MAX_PATH_LENGTH
            ? {}
            : { folder: error.folder }),
          reason: "read_denial_shared_ancestor",
          status: "unavailable",
        },
      }
    : { reason: "failed" };

const outputOf = (
  context: Context,
  artifact: ResolvedSkillsPackage,
  home: string,
): Effect.Effect<Output> =>
  Effect.gen(function* () {
    const started = yield* Ref.make(Option.none<ManagedProcess>());
    return yield* run(context, { artifact, home }, started).pipe(
      Effect.catch((error) => Effect.succeed(failedOutput(error))),
      Effect.onExit(() => fenceIfUnknown(context.fenced, started)),
    );
  });

/**
 * A listed Skill becomes its parent folder, or nothing. The folder and the
 * Skill must both resolve, symlinks followed, to a place under the real home;
 * the folder appears relative to that real home.
 */
const folderOf = (context: Context, home: string, entry: Entry) =>
  Effect.gen(function* () {
    if (!isAbsolute(entry.path)) return [];
    const [skill, folder] = yield* Effect.all([
      context.fileSystem.realPath(entry.path),
      context.fileSystem.realPath(dirname(entry.path)),
    ]);
    if (!insideDirectory(home, skill) || !insideDirectory(home, folder))
      return [];
    const shown = join("~", relative(home, folder).split(sep).join("/"));
    if (shown.length > MAX_PATH_LENGTH) return [];
    return entry.agents.flatMap((agent) => {
      const harness = AGENT_HARNESS.get(agent);
      return harness === undefined
        ? []
        : [{ harness, path: shown } satisfies SkillFolder];
    });
  }).pipe(Effect.orElseSucceed((): readonly SkillFolder[] => []));

const unique = (folders: readonly SkillFolder[]): readonly SkillFolder[] => {
  const seen = new Set<string>();
  return folders.filter((folder) => {
    const key = `${folder.harness}\0${folder.path}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const foldersFrom = (
  context: Context,
  home: string,
  stdout: string,
): Effect.Effect<SkillsReading> =>
  Option.match(Schema.decodeUnknownOption(entriesSchema)(stdout), {
    onNone: () => Effect.succeed(unavailable("invalid_output")),
    onSome: (entries) =>
      Effect.forEach(entries, (entry) => folderOf(context, home, entry), {
        concurrency: 8,
      }).pipe(
        Effect.map((folders): SkillsReading => {
          const found = unique(folders.flat());
          return AGENT_HARNESS_NAMES.some(
            (harness) =>
              found.filter((folder) => folder.harness === harness).length >
              MAX_FOLDERS,
          )
            ? unavailable("output_too_large")
            : { folders: found, status: "ok" };
        }),
      ),
  });

const readAll = (context: Context) =>
  Effect.gen(function* () {
    if (yield* Ref.get(context.fenced)) return unavailable("failed");
    const artifact = yield* context.artifact;
    if (Option.isNone(artifact)) return unavailable("failed");
    const home = yield* context.fileSystem
      .realPath(context.environment.HOME ?? "")
      .pipe(Effect.option);
    if (Option.isNone(home)) return unavailable("failed");
    const output = yield* outputOf(context, artifact.value, home.value);
    if ("refusal" in output) return output.refusal;
    return "reason" in output
      ? unavailable(output.reason)
      : yield* foldersFrom(context, home.value, output.stdout);
  });

const readWith = (context: Context) =>
  Effect.fn("SkillsList.list")(function* (): Effect.fn.Return<SkillsReading> {
    if (context.platform !== "linux") return unavailable("unsupported");
    const reading = yield* context.reads
      .withPermits(1)(readAll(context))
      .pipe(Effect.timeoutOption(context.timeout));
    return Option.isNone(reading) ? unavailable("timeout") : reading.value;
  });

/** The child sees the inherited keys that exist, plus the fixed values. */
const childEnvironment = (
  inherited: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string>> => ({
  ...Object.fromEntries(
    SKILLS_LISTING_INHERITED_KEYS.flatMap((key) => {
      const value = inherited[key];
      return value === undefined ? [] : [[key, value] as const];
    }),
  ),
  ...SKILLS_LISTING_FIXED_ENVIRONMENT,
});

/**
 * The package check starts in the background with the service and a passing
 * answer stays. A refusal or a check the deadline cuts short stores nothing, so
 * the next read tries again. Reads and the warm-up share one permit, so one
 * check runs at a time and the memo needs no lock.
 */
const inspectOnce = (
  fromUrl: string | undefined,
  fileSystem: FileSystem.FileSystem,
) =>
  Effect.gen(function* () {
    const memo = yield* Ref.make(
      Option.none<Option.Option<ResolvedSkillsPackage>>(),
    );
    return Effect.gen(function* () {
      const known = yield* Ref.get(memo);
      if (Option.isSome(known)) return known.value;
      const found = yield* inspectSkillsPackage({
        fromUrl: fromUrl ?? import.meta.url,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.option,
      );
      // Keep no refusal: an operator who fixes the files gets a fresh check.
      if (Option.isSome(found)) yield* Ref.set(memo, Option.some(found));
      return found;
    });
  });

const warmUp = (
  reads: Semaphore.Semaphore,
  artifact: Effect.Effect<unknown>,
  timeout: Duration.Input = DEFAULT_WARM_UP_TIMEOUT,
) =>
  Effect.forkScoped(
    reads.withPermits(1)(artifact.pipe(Effect.timeout(timeout), Effect.ignore)),
  );

export const makeSkillsListService = (
  input: SkillsListInput,
): Effect.Effect<
  SkillsListService,
  never,
  FileSystem.FileSystem | Scope.Scope | SecureRandom.SecureRandom
> =>
  Effect.gen(function* () {
    // A package that is missing or refused turns the scope off, never the Node.
    const fileSystem = yield* FileSystem.FileSystem;
    const artifact = yield* inspectOnce(input.fromUrl, fileSystem);
    const platform = input.platform ?? process.platform;
    const reads = yield* Semaphore.make(1);
    // Warm the package check in the background, so the first read finds it done; a failure or a deadline leaves the memo cold.
    if (platform === "linux") {
      yield* warmUp(reads, artifact, input.warmUpTimeout);
    }
    const read = readWith({
      artifact,
      crypto: yield* SecureRandom.SecureRandom,
      environment: childEnvironment(input.environment),
      fenced: yield* Ref.make(false),
      fileSystem,
      manager: input.manager,
      platform,
      readDenials: input.readDenials ?? [],
      reads,
      timeout: input.timeout ?? DEFAULT_TIMEOUT,
    });
    return { list: () => read() };
  });
