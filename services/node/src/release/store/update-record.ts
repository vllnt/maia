import { join } from "node:path";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import { Effect, FileSystem, Schema } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { ReleaseLayout } from "../base/index.js";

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

const namesIn = (directory: string) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.readDirectory(directory),
  ).pipe(
    Effect.catch((error) =>
      error.reason._tag === "NotFound"
        ? Effect.succeed<string[]>([])
        : Effect.fail(error),
    ),
    Effect.mapError(failedTo("list update records")),
  );

/**
 * One record's text, read as `homeFileText` reads; a record gone since its
 * listing fails too. Every failure is `release_failed`, as a failed read of
 * a record always was.
 */
const recordText = (path: string) =>
  homeFileText(path, "An update record").pipe(
    Effect.mapError((error) =>
      makeNodeRuntimeError("release_failed", error.message),
    ),
    Effect.flatMap((text) =>
      text === undefined
        ? Effect.fail(
            makeNodeRuntimeError(
              "release_failed",
              "An update record went missing after its listing.",
            ),
          )
        : Effect.succeed(text),
    ),
  );

/** Every update record, oldest expiry first. A missing folder holds none. */
export const listUpdates = (layout: ReleaseLayout) =>
  Effect.gen(function* () {
    const names = (yield* namesIn(layout.updatesDirectory)).filter((name) =>
      RECORD_FILE.test(name),
    );
    const records = yield* Effect.forEach(names, (name) =>
      recordText(join(layout.updatesDirectory, name)).pipe(
        Effect.flatMap(decodeRecord),
      ),
    );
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
  namesIn(layout.updatesDirectory).pipe(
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
