import { join } from "node:path";

import { Effect, FileSystem, Option } from "effect";

const FILE_NAME = "loopback-port";
const TEMPORARY_SUFFIX = ".tmp";
const PRIVATE_FILE_MODE = 0o600;
const GROUP_AND_WORLD_BITS = 0o077;
const STORED_PORT = /^[1-9]\d{3,4}$/u;
const MINIMUM_PORT = 1024;
const MAXIMUM_PORT = 65_535;

/**
 * The port the loopback listener served on last time. A restarted Node serves
 * from the same origin, so a client or helper that kept the origin can call
 * back. The file sits in the Node's owner-private state folder, one per
 * profile. Nothing here fails a start: an unreadable or invalid value counts
 * as no value, and a failed write logs a warning and leaves the old value.
 */
export type LoopbackPortStore = {
  /** The stored port, or none when the file is missing, shared, unreadable or holds anything but a port from 1024 to 65535. */
  readonly read: Effect.Effect<Option.Option<number>>;
  /** Stores the port atomically, as an owner-private file. */
  readonly write: (port: number) => Effect.Effect<void>;
};

/** Decimal digits for a port from 1024 to 65535 give that port; anything else gives none. */
export const parseLoopbackPort = (text: string): Option.Option<number> => {
  const trimmed = text.trim();
  if (!STORED_PORT.test(trimmed)) return Option.none();
  const port = Number(trimmed);
  return port >= MINIMUM_PORT && port <= MAXIMUM_PORT
    ? Option.some(port)
    : Option.none();
};

const readStored = (
  fileSystem: FileSystem.FileSystem,
  path: string,
): Effect.Effect<Option.Option<number>> =>
  Effect.gen(function* () {
    const info = yield* fileSystem.stat(path);
    if (info.type !== "File" || (info.mode & GROUP_AND_WORLD_BITS) !== 0) {
      return Option.none<number>();
    }
    return parseLoopbackPort(yield* fileSystem.readFileString(path));
  }).pipe(Effect.orElseSucceed(() => Option.none<number>()));

const writeStored = (
  fileSystem: FileSystem.FileSystem,
  path: string,
  port: number,
): Effect.Effect<void> => {
  const temporary = `${path}${TEMPORARY_SUFFIX}`;
  return fileSystem.remove(temporary, { force: true }).pipe(
    Effect.andThen(
      fileSystem.writeFileString(temporary, `${String(port)}\n`, {
        flag: "wx",
        mode: PRIVATE_FILE_MODE,
      }),
    ),
    Effect.andThen(fileSystem.rename(temporary, path)),
    Effect.catch(() => Effect.logWarning("maia.node.loopback_port_not_stored")),
  );
};

/** The store of a profile, inside the owner-private state folder the Node already prepared. */
export const makeLoopbackPortStore = Effect.fn("LoopbackPortStore.make")(
  function* (
    stateDirectory: string,
  ): Effect.fn.Return<LoopbackPortStore, never, FileSystem.FileSystem> {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = join(stateDirectory, FILE_NAME);
    return {
      read: readStored(fileSystem, path),
      write: (port) => writeStored(fileSystem, path, port),
    };
  },
);
