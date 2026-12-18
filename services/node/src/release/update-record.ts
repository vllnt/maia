import { join } from "node:path";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import { Effect, FileSystem, Option, Schema } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { refuse, type ReleaseLayout } from "./layout.js";
import { decoder } from "./records.js";
import {
  ensureDirectory,
  failedTo,
  homeFileText,
  replaceAtomically,
  sweepTemporaries,
} from "./store.js";

export const UPDATE_FORMAT = "maia.release-update/v1";
const RECORD_FILE = /^[0-9a-f]{32}\.json$/u;
const TEMPORARY_RECORD = /^([0-9a-f]{32}\.json)\.new-/u;

const selectionSchema = Schema.Struct({
  current: Schema.String,
  interpreter: Schema.String,
  previous: Schema.optionalKey(Schema.String),
  profile: Schema.String,
});

/**
 * One update, from its preview to the selection. `planned` waits for a
 * confirmation, `applying` marks the commit as started, `selected` is the
 * receipt and `abandoned` a plan nobody can apply any more. The record holds
 * the whole expected selection, so a confirmation binds to more than the
 * plan digest.
 */
const recordSchema = Schema.Struct({
  actor: Schema.Struct({ name: Schema.String, uid: Schema.Number }),
  /** Where the profile keeps its database; the plan digest holds the file's metadata, not its place. */
  database: Schema.String,
  digest: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
  expiresAt: Schema.String,
  format: Schema.Literal(UPDATE_FORMAT),
  /** The canonical Maia home that holds the record. */
  home: Schema.String,
  id: Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/u)),
  phase: Schema.Literals(["planned", "applying", "selected", "abandoned"]),
  profile: Schema.String,
  request: Schema.String,
  selectionAfter: selectionSchema,
  selectionBefore: Schema.optionalKey(selectionSchema),
  to: Schema.String,
});

export type UpdateRecord = typeof recordSchema.Type;
export type Actor = UpdateRecord["actor"];

const decodeRecord = decoder(recordSchema, UPDATE_FORMAT, "update record");

/** A fresh 32-character id; every preview gets its own. */
export const newUpdateId = Effect.gen(function* () {
  const crypto = yield* SecureRandom.SecureRandom;
  return (yield* Effect.orDie(crypto.uuidV4())).replaceAll("-", "");
}).pipe(Effect.provide(NodeCrypto.layer));

/** The names in `directory`; a missing one holds none unless it must be `present`. */
const namesIn = (directory: string, expected: "absent" | "present") =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.readDirectory(directory),
  ).pipe(
    Effect.catch((error) =>
      expected === "absent" && error.reason._tag === "NotFound"
        ? Effect.succeed<string[]>([])
        : Effect.fail(error),
    ),
    Effect.mapError(failedTo("list update records")),
  );

/** One record's text, read as `homeFileText` reads; a record gone since its listing fails too. */
const recordText = (path: string) =>
  homeFileText(path, "An update record").pipe(
    Effect.flatMap((text) =>
      text === undefined
        ? Effect.fail(
            refuse("An update record went missing after its listing."),
          )
        : Effect.succeed(text),
    ),
  );

/**
 * `updates/` by its device and inode, or "missing" when nothing is there.
 * A link or anything but a folder fails.
 */
const folderMark = (directory: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const found = yield* fileSystem.lstat(directory).pipe(
      Effect.map(Option.some),
      Effect.catch((error) =>
        error.reason._tag === "NotFound"
          ? Effect.succeedNone
          : Effect.fail(error),
      ),
      Effect.mapError(failedTo("inspect updates/")),
    );
    if (Option.isNone(found)) return "missing";
    const { dev, ino, type } = found.value;
    if (type !== "Directory" || Option.isNone(ino)) {
      return yield* Effect.fail(
        refuse(
          "updates/ is a symbolic link or not a folder; Maia does not follow links in its home.",
        ),
      );
    }
    return `${String(dev)}:${String(ino.value)}`;
  });

/**
 * Every update record, oldest expiry first. A folder missing before the
 * listing and still after it holds none; once Maia sees `updates/` as a
 * folder, a listing that finds no folder fails. `updates/`
 * must be the same folder, by device and inode, before its listing and
 * after it reads its last record, so a folder swapped for a link meanwhile
 * fails instead of lending its records.
 */
export const listUpdates = (layout: ReleaseLayout) =>
  Effect.gen(function* () {
    const before = yield* folderMark(layout.updatesDirectory);
    const names = (yield* namesIn(
      layout.updatesDirectory,
      before === "missing" ? "absent" : "present",
    )).filter((name) => RECORD_FILE.test(name));
    const records = yield* Effect.forEach(names, (name) =>
      recordText(join(layout.updatesDirectory, name)).pipe(
        Effect.flatMap(decodeRecord),
      ),
    );
    if ((yield* folderMark(layout.updatesDirectory)) !== before) {
      return yield* Effect.fail(
        refuse(
          "updates/ changed while Maia read its records; Maia does not follow links in its home.",
        ),
      );
    }
    return records.toSorted(
      (left, right) =>
        left.expiresAt.localeCompare(right.expiresAt) ||
        left.id.localeCompare(right.id),
    );
  });

/** Creates or replaces one record in a single rename. */
export const writeUpdate = (layout: ReleaseLayout, record: UpdateRecord) =>
  ensureDirectory(layout.updatesDirectory, {
    label: "updates/",
    privateMode: true,
  }).pipe(
    Effect.andThen(
      replaceAtomically(
        join(layout.updatesDirectory, `${record.id}.json`),
        `${JSON.stringify(record)}\n`,
        0o600,
      ),
    ),
  );

/** Removes the temporaries that crashed writes left beside records. The crashed attempt's id is unknown now, so match them by name. */
export const sweepUpdates = (layout: ReleaseLayout) =>
  namesIn(layout.updatesDirectory, "absent").pipe(
    Effect.map((names) => [
      ...new Set(
        names.flatMap((name) => TEMPORARY_RECORD.exec(name)?.[1] ?? []),
      ),
    ]),
    Effect.flatMap((records) =>
      Effect.forEach(
        records,
        (record) => sweepTemporaries(join(layout.updatesDirectory, record)),
        { discard: true },
      ),
    ),
  );

/** Ends every update that has not finished, so a confirmation made before a change of the selection cannot apply after it. */
export const retireUpdates = (layout: ReleaseLayout) =>
  listUpdates(layout).pipe(
    Effect.flatMap((records) =>
      Effect.forEach(
        records.filter(
          ({ phase }) => phase === "planned" || phase === "applying",
        ),
        (record) => writeUpdate(layout, { ...record, phase: "abandoned" }),
        { discard: true },
      ),
    ),
  );
