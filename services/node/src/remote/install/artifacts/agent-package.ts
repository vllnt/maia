import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";

import { Effect, FileSystem } from "effect";

import {
  type AgentPackage,
  checksumLines,
  packageDigest,
} from "../../host/index.js";
import type { RemoteInstallError } from "../step/index.js";

import { hashFile, invalid } from "./manifest.js";

const MANAGED_WORKER_ENTRY = "dist/managed-worker/main.js";
const MAX_PACKAGE_FILES = 4096;
/**
 * The commit and package-upload scripts embed the package's checksum list,
 * and a remote script travels as one argument of at most 120 KiB in base64.
 */
const MAX_PACKAGE_CHECKSUM_BYTES = 48 * 1024;

const packageRootOf = (bundlePath: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    // The real path: under pnpm the dependency sits beside the real package
    // in .pnpm/, not beside the link that names the release.
    const realBundle = yield* fileSystem.realPath(bundlePath);
    const entry = yield* Effect.try({
      catch: () =>
        invalid(
          "The bundle cannot resolve @maiaos/agent/managed-worker; install or copy the package beside it.",
        ),
      try: () =>
        createRequire(realBundle).resolve("@maiaos/agent/managed-worker"),
    });
    const root = yield* fileSystem.realPath(
      resolve(entry, ...MANAGED_WORKER_ENTRY.split("/").map(() => "..")),
    );
    return root;
  });

/** Every regular file of the package the worker closure covers, refusing links. */
const packageFiles = (root: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const distribution = yield* fileSystem.readDirectory(join(root, "dist"), {
      recursive: true,
    });
    const candidates = [
      "package.json",
      "README.md",
      ...distribution.map((path) => `dist/${path.split(sep).join("/")}`),
    ];
    if (candidates.length > MAX_PACKAGE_FILES) {
      return yield* Effect.fail(
        invalid("The @maiaos/agent package is too large."),
      );
    }
    const files = yield* Effect.forEach(candidates, (path) =>
      packageFile(root, path, "The @maiaos/agent package"),
    );
    const regular = files.filter((file) => file !== undefined);
    return Buffer.byteLength(checksumLines(regular)) >
      MAX_PACKAGE_CHECKSUM_BYTES
      ? yield* Effect.fail(
          invalid(
            "The @maiaos/agent package lists too many files for one remote install script.",
          ),
        )
      : regular;
  });

export const packageFile = (root: string, path: string, owner: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const linked = yield* fileSystem.readLink(join(root, path)).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (linked) {
      return yield* Effect.fail(
        invalid(`${owner} holds a symbolic link: ${path}.`),
      );
    }
    const info = yield* fileSystem.stat(join(root, path));
    if (info.type === "Directory") return;
    const file = yield* hashFile(join(root, path));
    return { bytes: file.bytes, path, sha256: file.sha256 };
  });

/**
 * The `@maiaos/agent` package the bundle resolves, as the Node will on the
 * host: package.json, README.md and dist, hashed file by file.
 */
export const readAgentPackage = (
  bundlePath: string,
): Effect.Effect<AgentPackage, RemoteInstallError, FileSystem.FileSystem> =>
  packageRootOf(bundlePath).pipe(
    Effect.flatMap((root) =>
      packageFiles(root).pipe(
        Effect.map((files) => ({
          bytes: files.reduce((sum, file) => sum + file.bytes, 0),
          files,
          root,
          sha256: packageDigest(files),
        })),
      ),
    ),
    Effect.catchTag("PlatformError", (error) =>
      Effect.fail(
        invalid(`Could not read the @maiaos/agent package: ${error.message}`),
      ),
    ),
  );
