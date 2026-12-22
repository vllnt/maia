import { Effect, type FileSystem, Option, type Path } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";

import type { ScreenSidecarOptions } from "./protocol.js";
import { transport, unavailable } from "./wire.js";

export type CandidateSpec = {
  readonly candidate: string;
  readonly trustedRoot: string;
};

const extension = () => (process.platform === "win32" ? ".exe" : "");

const siblingName = () =>
  `maia-screen-${process.platform}-${process.arch}${extension()}`;

export const posixUidError = (
  stat: FileSystem.File.Info,
  allowRoot: boolean,
): string | undefined => {
  if (process.platform === "win32") return undefined;
  const uid = process.getuid?.();
  const owner = Option.getOrUndefined(stat.uid);
  if (uid === undefined || owner === undefined) {
    return "Cannot verify owner of maia-screen path.";
  }
  if (owner !== uid && (!allowRoot || owner !== 0)) {
    return "The maia-screen path must be owned by the current user.";
  }
  return undefined;
};

export const resolveRealPath = (
  fileSystem: FileSystem.FileSystem,
  target: string,
): Effect.Effect<string, NodeRuntimeError> =>
  fileSystem
    .realPath(target)
    .pipe(
      Effect.mapError(() =>
        transport("Could not resolve the maia-screen canonical path.", false),
      ),
    );

/** Explicit development checkout root for non-release Node builds. */
export const developmentRootFromNodeExecutable = (
  nodeExecutablePath?: string,
  commit?: string,
): string | undefined => {
  if (commit !== undefined || nodeExecutablePath === undefined)
    return undefined;
  const normalized = nodeExecutablePath.replaceAll("\\", "/");
  return /^(.*)\/services\/node\/(?:dist|src)\/bin\/maia-node\.[cm]?[jt]s$/u.exec(
    normalized,
  )?.[1];
};

const siblingSpec = (
  path: Path.Path,
  nodeExecutablePath: string | undefined,
): readonly CandidateSpec[] => {
  if (nodeExecutablePath === undefined) return [];
  const directory = path.dirname(nodeExecutablePath);
  return [
    {
      candidate: path.join(directory, siblingName()),
      trustedRoot: directory,
    },
  ];
};

export const candidateSpecs = (
  path: Path.Path,
  options: ScreenSidecarOptions,
): readonly CandidateSpec[] => {
  const root = options.developmentRoot;
  const development =
    root === undefined
      ? []
      : ["release", "debug"].map((profile) => ({
          candidate: path.join(
            root,
            "target",
            profile,
            `maia-screen${extension()}`,
          ),
          trustedRoot: root,
        }));
  return [...siblingSpec(path, options.nodeExecutablePath), ...development];
};

export const requireBinary = (found: string | undefined, message: string) =>
  found === undefined
    ? Effect.fail(unavailable(message))
    : Effect.succeed(found);
