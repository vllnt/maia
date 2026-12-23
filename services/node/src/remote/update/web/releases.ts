import { basename, dirname, join } from "node:path";

import { Effect, FileSystem } from "effect";

import {
  bounded,
  failure,
  RELEASE_FILE,
  RELEASE_NAME,
  STAGING_PREFIX,
} from "./limits.js";

/** What the swap program reported live: the release and the one before it, empty when none. */
export type Live = { readonly previous: string; readonly version: string };

export const liveOf = (stdout: string): Live => {
  const fields = new Map(
    stdout.split("\n").flatMap((line): [string, string][] => {
      const at = line.indexOf("=");
      return at < 1 ? [] : [[line.slice(0, at), line.slice(at + 1)]];
    }),
  );
  return {
    previous: fields.get("previous") ?? "",
    version: fields.get("version") ?? "",
  };
};

export const reasonOf = (stderr: string): string => {
  const line = stderr.split("\n").find((text) => text.trim() !== "");
  return line === undefined ? "" : `: ${bounded(line)}`;
};

/**
 * Whether the folder belongs to this step: not a link, and either a staging
 * folder a dead run left, or a folder of a web release. The check keeps a
 * releases path set to the wrong folder from costing anything but the web
 * releases and staging folders in it.
 */
const isOurs = (path: string, name: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const isLink = yield* fileSystem.readLink(path).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (isLink || (yield* fileSystem.stat(path)).type !== "Directory") {
      return false;
    }
    return name.startsWith(STAGING_PREFIX)
      ? true
      : RELEASE_NAME.test(name) &&
          (yield* fileSystem.exists(join(path, RELEASE_FILE)));
  }).pipe(Effect.orElseSucceed(() => false));

/**
 * Removes a folder of `releases`. A release folder first takes a staging
 * name, so a removal cut short leaves a staging folder, which the next tidy
 * removes, and never part of a release under the release's name.
 */
const removeFolder = (releases: string, name: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = join(releases, name);
    if (name.startsWith(STAGING_PREFIX)) {
      return yield* fileSystem.remove(path, { force: true, recursive: true });
    }
    const doomed = yield* fileSystem.makeTempDirectory({
      directory: releases,
      prefix: STAGING_PREFIX,
    });
    yield* fileSystem.rename(path, doomed);
    yield* fileSystem.remove(doomed, { force: true, recursive: true });
  });

/**
 * Removes the release folders directly under `releases` but the live one and
 * the one before it, and the staging folders. The swap program reports the
 * one before by its real path; a path outside the releases folder keeps
 * nothing. A removal never follows a link, and a failure leaves the folder
 * for the next swap: the swap itself succeeded.
 */
export const tidy = (releases: string, version: string, previous: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const folders = [releases, yield* fileSystem.realPath(releases)];
    const keep = new Set(
      folders.includes(dirname(previous))
        ? [version, basename(previous)]
        : [version],
    );
    const names = yield* fileSystem.readDirectory(releases);
    yield* Effect.forEach(
      names.filter((name) => !keep.has(name)),
      (name) =>
        Effect.gen(function* () {
          if (yield* isOurs(join(releases, name), name)) {
            yield* removeFolder(releases, name);
          }
        }),
      { discard: true },
    );
  }).pipe(Effect.ignore);

export const hasFolder = (folder: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    return yield* fileSystem.exists(folder);
  }).pipe(
    Effect.mapError(() =>
      failure("The releases folder of the web app cannot be read."),
    ),
  );
