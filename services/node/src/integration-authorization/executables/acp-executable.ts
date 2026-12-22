import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { Duration, Effect, FileSystem, Layer, Option } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import type { AcpEntry } from "../../harness/acp-entry/index.js";
import { resolveHarnessExecutable } from "../../harness/installed/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

const MACHO = /^(?:bebafeca|cafebabe|cefaedfe|cffaedfe|feedface|feedfacf)$/u;
const ELF_MACHINE: Readonly<Partial<Record<NodeJS.Architecture, number>>> = {
  arm64: 183,
  x64: 62,
};
const SPAWNER = NodeChildProcessSpawner.layer.pipe(
  Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
);

export type AcpExecutableProvenanceOptions = {
  readonly arch?: NodeJS.Architecture;
  readonly fileSystem?: FileSystem.FileSystem;
  readonly platform?: NodeJS.Platform;
  readonly verifyDarwinSignature?: (
    path: string,
    teamId: string,
  ) => Effect.Effect<boolean>;
};

/** Codesign rule pinning macOS verification to a vendor team (B3). */
export const darwinCodesignRequirement = (teamId: string): string =>
  `anchor apple generic and certificate leaf[subject.OU] = "${teamId}"`;

/** Binds an ACP integration approval to the entry's pinned argv and signer policy (B3). */
export const acpVouchPolicyRevision = (
  entry: Pick<AcpEntry, "darwinTeamId" | "id" | "serverArguments">,
): string => {
  const hash = createHash("sha256")
    .update(
      JSON.stringify({
        args: entry.serverArguments,
        ...(entry.darwinTeamId === undefined
          ? {}
          : { darwinTeamId: entry.darwinTeamId }),
      }),
    )
    .digest("hex")
    .slice(0, 16);
  return `h4-${entry.id}-vouch-v2:${hash}`;
};

const verifyCodesign = (path: string, teamId: string): Effect.Effect<boolean> =>
  ChildProcessSpawner.use((spawner) =>
    spawner.spawn(
      ChildProcess.make(
        "/usr/bin/codesign",
        [
          "--verify",
          "--strict",
          `-R=${darwinCodesignRequirement(teamId)}`,
          path,
        ],
        {
          cwd: "/",
          env: {},
          extendEnv: false,
          forceKillAfter: Duration.millis(500),
          stderr: "ignore",
          stdin: "ignore",
          stdout: "ignore",
        },
      ),
    ),
  ).pipe(
    Effect.flatMap((handle) => handle.exitCode),
    Effect.scoped,
    Effect.timeoutOption(Duration.seconds(5)),
    Effect.map((result) => Option.isSome(result) && Number(result.value) === 0),
    Effect.orElseSucceed(() => false),
    Effect.provide(SPAWNER),
  );

const headerProblem = (
  platform: "darwin" | "linux",
  arch: NodeJS.Architecture,
  header: { readonly buf: Buffer; readonly n: number },
): string | undefined => {
  const { buf, n } = header;
  if (n >= 2 && buf[0] === 0x23 && buf[1] === 0x21)
    return "is a script or forwarding shim";
  const magic = n >= 4 ? buf.subarray(0, 4).toString("hex") : "";
  if (platform === "darwin")
    return MACHO.test(magic) ? undefined : "is not a native macOS binary";
  const machine = ELF_MACHINE[arch] ?? 0;
  const type = n >= 20 ? buf.readUInt16LE(16) : 0;
  const ok =
    machine > 0 &&
    magic === "7f454c46" &&
    buf[4] === 2 &&
    buf[5] === 1 &&
    buf[6] === 1 &&
    (type === 2 || type === 3) &&
    buf.readUInt16LE(18) === machine;
  return ok ? undefined : `is not a native Linux ${arch} ELF executable`;
};

const readHeader = (
  fs: FileSystem.FileSystem,
  path: string,
  missing: ReturnType<typeof makeNodeRuntimeError>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const file = yield* fs.open(path, { flag: "r" });
      const info = yield* file.stat;
      if (info.type !== "File" || info.size <= 0n)
        return yield* Effect.fail(missing);
      const buf = Buffer.alloc(64);
      const n = yield* file.read(buf);
      const inode = Option.isSome(info.ino)
        ? { inode: info.ino.value.toString() }
        : {};
      const identity = {
        device: info.dev.toString(),
        ...inode,
        path,
        sizeBytes: info.size.toString(),
      };
      return { buf, identity, n };
    }).pipe(
      Effect.mapError((error) =>
        error._tag === "NodeRuntimeError" ? error : missing,
      ),
    ),
  );

const resolveCanonical = (
  entry: Pick<AcpEntry, "command" | "label">,
  searchPath: string,
  fileSystem?: FileSystem.FileSystem,
) =>
  Effect.gen(function* () {
    const missing = makeNodeRuntimeError(
      "resource_not_found",
      `The closed-catalog ${entry.label} integration target is unavailable.`,
    );
    const resolution = yield* resolveHarnessExecutable(
      { executableNames: [entry.command] },
      searchPath,
    );
    if (
      resolution.state !== "resolved" ||
      resolution.executable.sizeBytes === "0"
    )
      return yield* Effect.fail(missing);
    const fs =
      fileSystem ??
      (yield* FileSystem.FileSystem.pipe(Effect.provide(NodeFileSystem.layer)));
    const path = yield* fs
      .realPath(resolution.executable.path)
      .pipe(Effect.mapError(() => missing));
    if (!isAbsolute(path)) return yield* Effect.fail(missing);
    return { fs, missing, path };
  });

const checkPlatform = (platform: NodeJS.Platform, label: string) =>
  platform === "darwin" || platform === "linux"
    ? Effect.succeed(platform)
    : Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          `${label} is unsupported on this platform.`,
        ),
      );

const invalidBinary = (label: string, path: string, why: string) =>
  Effect.fail(
    makeNodeRuntimeError(
      "configuration_invalid",
      `The ${label} executable at ${path} ${why}.`,
    ),
  );

const verifyDarwin = (
  entry: Pick<AcpEntry, "darwinTeamId" | "label">,
  path: string,
  verify: (path: string, teamId: string) => Effect.Effect<boolean>,
) =>
  Effect.gen(function* () {
    const teamId = entry.darwinTeamId;
    if (teamId === undefined)
      return yield* invalidBinary(
        entry.label,
        path,
        "has no pinned macOS signing team",
      );
    if (!(yield* verify(path, teamId)))
      return yield* invalidBinary(
        entry.label,
        path,
        `failed macOS code signature verification for team ${teamId}`,
      );
  });

/** Resolves the native ACP binary on PATH, refuses scripts/shims, and verifies platform binary checks (B3). */
export const resolveAcpExecutable = Effect.fn("AcpExecutable.resolve")(
  function* (
    entry: Pick<AcpEntry, "command" | "darwinTeamId" | "id" | "label">,
    searchPath: string,
    options: AcpExecutableProvenanceOptions = {},
  ) {
    const os = options.platform ?? process.platform;
    const platform = yield* checkPlatform(os, entry.label);
    const { fs, missing, path } = yield* resolveCanonical(
      entry,
      searchPath,
      options.fileSystem,
    );
    const header = yield* readHeader(fs, path, missing);
    const problem = headerProblem(
      platform,
      options.arch ?? process.arch,
      header,
    );
    if (problem !== undefined)
      return yield* invalidBinary(entry.label, path, problem);
    if (platform === "darwin")
      yield* verifyDarwin(
        entry,
        path,
        options.verifyDarwinSignature ?? verifyCodesign,
      );
    return header.identity;
  },
);
