import { Effect, Layer, Schema, Stdio, Stream } from "effect";

import { FreeSpace } from "../../../release/index.js";
import {
  CANARY_2,
  fakeAssets,
  fakeSource,
  NIGHTLY_1,
  NIGHTLY_2,
  NIGHTLY_3,
  platformLayer,
  type ReleaseWorld,
} from "../../../testing/release-fixture.js";
import { type NodeCliIo, runNodeCli } from "../../index.js";

const releases = new Map(
  [NIGHTLY_1, NIGHTLY_2, NIGHTLY_3, CANARY_2].map(
    (version) => [version, fakeAssets(version)] as const,
  ),
);

export const roomFor = (bytes: number) =>
  Layer.succeed(
    FreeSpace,
    FreeSpace.of({ available: () => Effect.succeed(bytes) }),
  );

/** What a run reads besides its arguments: the free disk space and a piped standard input. */
type CliSetup = {
  readonly space?: Layer.Layer<FreeSpace>;
  readonly stdin?: string;
};

export const cli = (
  world: ReleaseWorld,
  arguments_: readonly string[],
  { space = roomFor(Number.MAX_SAFE_INTEGER), stdin = "" }: CliSetup = {},
) =>
  Effect.gen(function* () {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const io: NodeCliIo = {
      stderr: (text) => void stderr.push(text),
      stdout: (text) => void stdout.push(text),
    };
    const exitCode = yield* runNodeCli(arguments_, {
      io,
      releaseHome: world.layout.root,
      releasePlatform: "darwin-arm64",
      releaseServices: Layer.mergeAll(
        platformLayer,
        space,
        fakeSource(releases, { canary: CANARY_2, nightly: NIGHTLY_2 }),
        Stdio.layerTest({
          stdin: Stream.make(new TextEncoder().encode(stdin)),
        }),
      ),
      runtimeRootOverride: world.runtimeRoot,
      version: "0.1.0-canary.2",
    }).pipe(Effect.provide(world.configuration));
    return { exitCode, stderr: stderr.join(""), stdout: stdout.join("") };
  });

export const jsonOf = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
);
