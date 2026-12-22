import { createHash } from "node:crypto";

import type { DetectedExecutor } from "@maiaos/protocol";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect, FileSystem, Option, Ref, Semaphore, Stream } from "effect";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import {
  type Context,
  DEFAULT_TIMEOUT,
  locate,
  MAX_DIGESTS,
  type Search,
  SYSTEM_DIRECTORIES,
  type VendorCliInput,
  type VendorCliService,
} from "./locate.js";
import {
  codexVersionAt,
  detectWith,
  inheritedEnvironment,
  sessionCliWith,
} from "./probe.js";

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
    const detect = detectWith(context);
    const cache = yield* Ref.make<ReadonlyMap<string, CachedDigest>>(new Map());
    return {
      codexVersion: (path) => read(codexVersionAt(context, path)),
      detect: (executor, options) => read(detect(executor, options)),
      locatePi: locatePiWith(context),
      sessionCli: () => read(sessionCliWith(context, input.maiaVersion)()),
      sha256: sha256With(context, cache),
    };
  });

export type {
  DetectOptions,
  SessionCli,
  VendorCliInput,
  VendorCliProbe,
  VendorCliService,
} from "./locate.js";
export { locateVendorCli } from "./locate.js";
export { inheritedEnvironment } from "./probe.js";
