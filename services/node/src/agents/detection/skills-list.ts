import type { Scope } from "effect";
import { Duration, Effect, FileSystem, Option, Ref, Semaphore } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import {
  hasAuthorizedSpawn,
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

import {
  type Context,
  foldersFrom,
  LISTING_LIMITS,
  LISTING_STREAMS,
  MAX_PATH_LENGTH,
  observe,
  type Output,
  type SkillsListService,
  type SkillsReading,
  unavailable,
} from "./skills-list/index.js";
export {
  type SharedAncestorRefusal,
  type SkillFolder,
  type SkillsHarness,
  type SkillsListService,
  type SkillsReading,
  type SkillsReason,
} from "./skills-list/index.js";
export { MAX_OUTPUT_BYTES } from "./skills-list/index.js";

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
