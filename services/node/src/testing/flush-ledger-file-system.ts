import { basename, dirname, join } from "node:path";

import { Effect, FileSystem, Layer } from "effect";

import { withHandleMethods } from "./file-handle.js";

const STAGING_PREFIX = ".staging-";

export type FlushLedger = {
  readonly layer: Layer.Layer<
    FileSystem.FileSystem,
    never,
    FileSystem.FileSystem
  >;
  /** The count of staging directories a rename published. */
  readonly published: () => number;
  /** The paths among `paths` whose files or entries changed after their last flush. */
  readonly unflushed: (paths: readonly string[]) => readonly string[];
  /** Entries of a staging tree that no flush covered when a rename published it. */
  readonly unflushedAtPublish: () => readonly string[];
};

type Ledger = {
  readonly changed: Map<string, number>;
  readonly flushed: Map<string, number>;
  readonly missed: string[];
  published: number;
  sequence: number;
};

/**
 * True when a flush came after the path's last change. A path that nothing in
 * the ledger changed counts as flushed unless `flushRequired`: a tree that
 * pnpm wrote reaches the ledger with no change on record, and a flush alone
 * makes it safe.
 */
const durable = (
  ledger: Ledger,
  path: string,
  flushRequired: boolean,
): boolean => {
  const flushedAt = ledger.flushed.get(path);
  const changedAt = ledger.changed.get(path);
  if (flushedAt === undefined) return changedAt === undefined && !flushRequired;
  return changedAt === undefined || flushedAt > changedAt;
};

const touch = (ledger: Ledger, ...paths: readonly string[]) => {
  ledger.sequence += 1;
  paths.forEach((path) => {
    ledger.changed.set(path, ledger.sequence);
  });
};

const carryOver = (ledger: Ledger, from: string, to: string) => {
  const flushedAt = ledger.flushed.get(from);
  const changedAt = ledger.changed.get(from);
  if (flushedAt !== undefined) ledger.flushed.set(to, flushedAt);
  if (changedAt !== undefined) ledger.changed.set(to, changedAt);
};

const writesTo = (flag: string | undefined): boolean =>
  flag !== undefined && flag !== "r";

const watchedFile = (
  ledger: Ledger,
  path: string,
  file: FileSystem.File,
): FileSystem.File =>
  withHandleMethods(file, {
    sync: Effect.suspend(() => {
      ledger.sequence += 1;
      ledger.flushed.set(path, ledger.sequence);
      return file.sync;
    }),
    truncate: (length) => {
      touch(ledger, path);
      return file.truncate(length);
    },
    write: (buffer) => {
      touch(ledger, path);
      return file.write(buffer);
    },
    writeAll: (buffer) => {
      touch(ledger, path);
      return file.writeAll(buffer);
    },
  });

const unflushedIn = (
  ledger: Ledger,
  real: FileSystem.FileSystem,
  root: string,
) =>
  Effect.gen(function* () {
    const entries = yield* real.readDirectory(root, { recursive: true });
    const paths = [root, ...entries.map((entry) => join(root, entry))];
    const links = yield* Effect.forEach(paths, (path) =>
      real.readLink(path).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      ),
    );
    ledger.missed.push(
      ...paths.filter(
        (path, index) => links[index] !== true && !durable(ledger, path, true),
      ),
    );
  }).pipe(Effect.orDie);

const recorded = (
  ledger: Ledger,
  real: FileSystem.FileSystem,
): Pick<
  FileSystem.FileSystem,
  "makeDirectory" | "open" | "remove" | "writeFile" | "writeFileString"
> => ({
  makeDirectory: (path, options) => {
    touch(ledger, dirname(path));
    return real.makeDirectory(path, options);
  },
  open: (path, options) => {
    if (writesTo(options?.flag)) touch(ledger, path, dirname(path));
    return real
      .open(path, options)
      .pipe(Effect.map((file) => watchedFile(ledger, path, file)));
  },
  remove: (path, options) => {
    touch(ledger, dirname(path));
    return real.remove(path, options);
  },
  writeFile: (path, data, options) => {
    touch(ledger, path, dirname(path));
    return real.writeFile(path, data, options);
  },
  writeFileString: (path, data, options) => {
    touch(ledger, path, dirname(path));
    return real.writeFileString(path, data, options);
  },
});

const decorated = (
  ledger: Ledger,
  real: FileSystem.FileSystem,
): FileSystem.FileSystem => ({
  ...real,
  ...recorded(ledger, real),
  rename: (from, to) =>
    Effect.gen(function* () {
      if (basename(from).startsWith(STAGING_PREFIX)) {
        ledger.published += 1;
        yield* unflushedIn(ledger, real, from);
      }
      carryOver(ledger, from, to);
      touch(ledger, dirname(from), dirname(to));
      return yield* real.rename(from, to);
    }),
});

/**
 * Wraps the real file system and notes every change and every flush, so a
 * test can ask what a power loss at a given moment would have lost: a file
 * whose data changed after its last flush, or a folder whose entries did.
 * A rename of a staging directory also records what in that tree no flush
 * had covered at the moment the rename published it.
 */
export const flushLedger = (): FlushLedger => {
  const ledger: Ledger = {
    changed: new Map(),
    flushed: new Map(),
    missed: [],
    published: 0,
    sequence: 0,
  };
  return {
    layer: Layer.effect(
      FileSystem.FileSystem,
      FileSystem.FileSystem.use((real) =>
        Effect.succeed(decorated(ledger, real)),
      ),
    ),
    published: () => ledger.published,
    unflushed: (paths) => paths.filter((path) => !durable(ledger, path, false)),
    unflushedAtPublish: () => ledger.missed,
  };
};
