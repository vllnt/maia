import { createHash, type Hash } from "node:crypto";

import {
  Deferred,
  type Duration,
  Effect,
  Exit,
  type FileSystem,
  Option,
  Ref,
  Stream,
} from "effect";

/** Claude compiles its version into the binary next to this constant, in every release. */
const VERSION_CONSTANT = /VERSION:"(\d+\.\d+\.\d+)",FEEDBACK_CHANNEL:/u;

/** Bytes kept from one chunk so a match that spans two chunks is still found. */
const OVERLAP = 64;

/** Answers remembered; a Node sees one approved Claude binary at a time. */
const REMEMBERED = 8;

/** A read that takes longer gives no version, and the launch keeps today's settings. */
const READ_DEADLINE: Duration.Input = "20 seconds";

type Scan = {
  readonly hash: Hash;
  readonly tail: string;
  readonly version: Option.Option<string>;
};

const scanned = (scan: Scan, chunk: Uint8Array): Scan => {
  const text = scan.tail + Buffer.from(chunk).toString("latin1");
  scan.hash.update(chunk);
  return {
    hash: scan.hash,
    tail: text.slice(-OVERLAP),
    version: Option.isSome(scan.version)
      ? scan.version
      : Option.fromNullishOr(VERSION_CONSTANT.exec(text)?.[1]),
  };
};

/** Streams the file once, hashing every byte and looking for the version constant. */
const readFile = (files: FileSystem.FileSystem, path: string) =>
  files.stream(path).pipe(
    Stream.runFold(
      (): Scan => ({
        hash: createHash("sha256"),
        tail: "",
        version: Option.none(),
      }),
      scanned,
    ),
    Effect.map((scan) => ({
      sha256: scan.hash.digest("hex"),
      version: scan.version,
    })),
  );

/** The approved binary's path and the digest the approval recorded for it. */
export type ApprovedExecutable = {
  readonly path: string;
  readonly sha256: string;
};

export type ExecutableVersionReader = (
  executable: ApprovedExecutable,
) => Effect.Effect<Option.Option<string>>;

/** The file Maia read: it changes when a different file takes the path. */
const fileKey = (
  files: FileSystem.FileSystem,
  executable: ApprovedExecutable,
) =>
  files.stat(executable.path).pipe(
    Effect.map((info) =>
      [
        executable.sha256,
        Option.getOrElse(info.ino, () => -1),
        info.dev,
        String(info.size),
        Option.match(info.mtime, {
          onNone: () => "",
          onSome: (date) => date.toISOString(),
        }),
      ].join(":"),
    ),
    Effect.option,
  );

type Remembered = Ref.Ref<ReadonlyMap<string, Option.Option<string>>>;

const remember = (
  remembered: Remembered,
  key: string,
  version: Option.Option<string>,
) =>
  Ref.update(
    remembered,
    (current) =>
      new Map([...current, [key, version] as const].slice(-REMEMBERED)),
  );

/** One lookup: the remembered answer, or one read of the file, remembered when it finishes. */
const lookup = (input: {
  readonly executable: ApprovedExecutable;
  readonly files: FileSystem.FileSystem;
  readonly remembered: Remembered;
}) =>
  Effect.gen(function* () {
    const { executable, files, remembered } = input;
    const key = yield* fileKey(files, executable);
    if (Option.isNone(key)) return Option.none<string>();
    const known = (yield* Ref.get(remembered)).get(key.value);
    if (known !== undefined) return known;
    const read = yield* Effect.option(readFile(files, executable.path));
    if (Option.isNone(read) || read.value.sha256 !== executable.sha256)
      return Option.none<string>();
    const { version } = read.value;
    yield* remember(remembered, key.value, version);
    return version;
  });

type Flights = Ref.Ref<
  ReadonlyMap<string, Deferred.Deferred<Option.Option<string>>>
>;

const withinDeadline = (
  deadline: Duration.Input,
  lookedUp: Effect.Effect<Option.Option<string>>,
) =>
  lookedUp.pipe(
    Effect.timeoutOption(deadline),
    Effect.map((answer) => Option.flatten(answer)),
  );

/** Ends a flight: removes it, then hands every waiter the leader's outcome, none unless the leader succeeded. */
const settled =
  (
    flights: Flights,
    id: string,
    flight: Deferred.Deferred<Option.Option<string>>,
  ) =>
  (exit: Exit.Exit<Option.Option<string>>) =>
    Ref.update(flights, (current) => {
      const next = new Map(current);
      next.delete(id);
      return next;
    }).pipe(
      Effect.andThen(
        Deferred.succeed(
          flight,
          Exit.isSuccess(exit) ? exit.value : Option.none<string>(),
        ),
      ),
    );

/** Leads the lookup for `id`, or joins the one in flight; the leader publishes its outcome whatever the end. */
const sharedLookup = (input: {
  readonly deadline: Duration.Input;
  readonly flights: Flights;
  readonly id: string;
  readonly lookedUp: Effect.Effect<Option.Option<string>>;
}) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const { deadline, flights, id, lookedUp } = input;
      const mine = yield* Deferred.make<Option.Option<string>>();
      const joined = yield* Ref.modify(flights, (current) =>
        current.has(id)
          ? ([current.get(id), current] as const)
          : ([undefined, new Map(current).set(id, mine)] as const),
      );
      if (joined !== undefined)
        return yield* restore(withinDeadline(deadline, Deferred.await(joined)));
      return yield* restore(withinDeadline(deadline, lookedUp)).pipe(
        Effect.onExit(settled(flights, id, mine)),
      );
    }),
  );

/**
 * Reads the Claude version from the approved binary's bytes without running
 * it, so no unverified bytes execute. One pass hashes the file and scans for
 * the version; the version counts when the hash equals the approved digest,
 * and any other bytes give none. The answer stays in memory by digest and file
 * identity: the same binary streams once, even for launches that start
 * together, and a Claude update brings a new digest and a new read. One
 * deadline covers the whole lookup, the stat included. Launches that arrive
 * while a lookup runs wait on it and share its outcome whatever the end, a
 * failure, a timeout or a cancellation included, so they never retry one after
 * another. A file Maia cannot read, a read past the deadline or a digest
 * mismatch gives none and is not remembered: a launch that starts afterwards
 * tries again.
 */
export const makeExecutableVersionReader = (
  files: FileSystem.FileSystem,
  deadline: Duration.Input = READ_DEADLINE,
): Effect.Effect<ExecutableVersionReader> =>
  Effect.all([
    Ref.make<ReadonlyMap<string, Option.Option<string>>>(new Map()),
    Ref.make<ReadonlyMap<string, Deferred.Deferred<Option.Option<string>>>>(
      new Map(),
    ),
  ]).pipe(
    Effect.map(
      ([remembered, flights]) =>
        (executable) =>
          sharedLookup({
            deadline,
            flights,
            id: `${executable.path}:${executable.sha256}`,
            lookedUp: lookup({ executable, files, remembered }),
          }),
    ),
  );
