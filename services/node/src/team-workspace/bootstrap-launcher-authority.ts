import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { isAbsolute } from "node:path";

import { Context, Effect, FileSystem, Layer } from "effect";

import { BootstrapCommitStore } from "./bootstrap-commit-store.js";
import {
  BootstrapLauncherAuthority,
  BootstrapPreviewError,
} from "./bootstrap-preview.js";

const unavailable = () =>
  new BootstrapPreviewError("bootstrap_authority_unavailable");
type Metadata = {
  readonly dev: string;
  readonly directory: boolean;
  readonly ino: string;
  readonly mode: number;
  readonly uid: number;
};

/** Small native boundary: Effect FileSystem.stat follows links; UID requires POSIX. */
export class BootstrapLauncherNative extends Context.Service<
  BootstrapLauncherNative,
  {
    readonly currentUid: Effect.Effect<number, BootstrapPreviewError>;
    readonly metadata: (
      path: string,
    ) => Effect.Effect<Metadata, BootstrapPreviewError>;
    readonly randomId: Effect.Effect<string, BootstrapPreviewError>;
  }
>()("@maiaos/node/team-workspace/BootstrapLauncherNative") {
  static readonly layer = Layer.succeed(BootstrapLauncherNative, {
    currentUid: Effect.try({
      catch: unavailable,
      try: () => {
        if (
          process.platform === "win32" ||
          typeof process.getuid !== "function"
        )
          throw unavailable();
        return process.getuid();
      },
    }),
    metadata: (path) =>
      Effect.try({
        catch: unavailable,
        try: () => {
          const stat = lstatSync(path, { bigint: true });
          return {
            dev: String(stat.dev),
            directory: stat.isDirectory() && !stat.isSymbolicLink(),
            ino: String(stat.ino),
            mode: Number(stat.mode),
            uid: Number(stat.uid),
          };
        },
      }),
    randomId: Effect.try({
      catch: unavailable,
      try: () => randomUUID().replaceAll("-", ""),
    }),
  });
}

/** INTERNAL metadata guard. Construct AFTER acquiring the exact process
 * profile lock and hold that scope through consumption/commit. InstanceLock
 * has no acquired-proof service; this layer neither claims nor reacquires it.
 * Trusted startup supplies config, never operation input. Ancestors are not
 * certified private, and sampling does not exclude same-account mutation races.
 */
export const bootstrapLauncherAuthorityMetadataLayer = (startup: {
  readonly nodeEpoch: string;
  readonly profileRoot: string;
}) =>
  Layer.effect(
    BootstrapLauncherAuthority,
    Effect.gen(function* () {
      const native = yield* BootstrapLauncherNative;
      const fs = yield* FileSystem.FileSystem;
      const store = yield* BootstrapCommitStore;
      const { nodeEpoch, profileRoot } = startup;
      yield* validateStartup(profileRoot, nodeEpoch);
      const inspect = inspectProfile(native, fs, profileRoot);
      const initial = yield* inspect;
      const check = inspect.pipe(
        Effect.flatMap((binding) =>
          binding === initial ? Effect.void : Effect.fail(unavailable()),
        ),
      );
      const read = Effect.gen(function* () {
        yield* check;
        const ownership = yield* store.readOwnership.pipe(
          Effect.mapError(unavailable),
        );
        yield* check;
        return { nodeEpoch, ownership, profileOwnerBinding: initial };
      });
      return { read, reserveIds: reserve(native, check) };
    }),
  );

const validateStartup = (root: string, epoch: string) =>
  isAbsolute(root) && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(epoch)
    ? Effect.void
    : Effect.fail(unavailable());

const inspectProfile = (
  native: BootstrapLauncherNative["Service"],
  fs: FileSystem.FileSystem,
  profileRoot: string,
) =>
  Effect.gen(function* () {
    const uid = yield* native.currentUid;
    const before = yield* native.metadata(profileRoot);
    const path = yield* fs.realPath(profileRoot);
    const after = yield* native.metadata(profileRoot);
    if (
      !Number.isSafeInteger(uid) ||
      uid < 0 ||
      !before.directory ||
      before.uid !== uid ||
      (before.mode & 0o7777) !== 0o700 ||
      JSON.stringify(before) !== JSON.stringify(after)
    )
      return yield* Effect.fail(unavailable());
    return JSON.stringify({ path, ...before });
  }).pipe(Effect.mapError(unavailable));

const reserve = (
  native: BootstrapLauncherNative["Service"],
  check: Effect.Effect<void, BootstrapPreviewError>,
) =>
  Effect.gen(function* () {
    yield* check;
    const ids = {
      clientId: `client_${yield* native.randomId}`,
      deviceId: `device_${yield* native.randomId}`,
      nodeId: `node_${yield* native.randomId}`,
      previewId: `preview_${yield* native.randomId}`,
      teamWorkspaceId: `team_workspace_${yield* native.randomId}`,
      userId: `user_${yield* native.randomId}`,
    };
    yield* check;
    return ids;
  });
