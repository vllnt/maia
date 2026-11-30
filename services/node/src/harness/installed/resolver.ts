import { constants } from "node:fs";
import { access, lstat, realpath, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";

import { Effect } from "effect";

import type { InstalledHarnessCatalogEntry } from "./catalog.js";
import { installedHarnessDetectionPolicy } from "./policy.js";

export type ResolvedHarnessExecutable = {
  readonly device: string;
  readonly executableName: string;
  readonly inode: string;
  readonly path: string;
  readonly sizeBytes: string;
};

export type HarnessExecutableResolution =
  | {
      readonly executable: ResolvedHarnessExecutable;
      readonly state: "resolved";
    }
  | {
      readonly executableName: string;
      readonly reason: "path_unsafe" | "permission_denied";
      readonly state: "blocked";
    }
  | {
      readonly reason: "path_invalid";
      readonly state: "blocked";
    }
  | { readonly state: "not_found" };

export type HarnessNativeFilesystemOperationResult<TValue> =
  | { readonly state: "saturated" }
  | { readonly state: "settled"; readonly value: TValue };

export type HarnessNativeFilesystemOperation = <TValue>(
  operation: () => PromiseLike<TValue>,
) => Effect.Effect<HarnessNativeFilesystemOperationResult<TValue>>;

type SearchPathResolution =
  | { readonly directories: readonly string[]; readonly state: "valid" }
  | { readonly state: "invalid" };

const isNodeErrorCode = (error: unknown, code: string): boolean =>
  error instanceof Error && "code" in error && error.code === code;

export const parseHarnessSearchPath = (value: string): SearchPathResolution => {
  if (
    value.length === 0 ||
    value.includes("\0") ||
    Buffer.byteLength(value, "utf8") >
      installedHarnessDetectionPolicy.maximumPathBytes
  ) {
    return { state: "invalid" };
  }
  const directories = value.split(delimiter);
  if (
    directories.length > installedHarnessDetectionPolicy.maximumPathEntries ||
    directories.some(
      (directory) => directory.length === 0 || !isAbsolute(directory),
    )
  ) {
    return { state: "invalid" };
  }
  return { directories: [...new Set(directories)], state: "valid" };
};

const blockedResolution = (
  executableName: string,
  error: unknown,
): HarnessExecutableResolution => ({
  executableName,
  reason: isNodeErrorCode(error, "EACCES")
    ? "permission_denied"
    : "path_unsafe",
  state: "blocked",
});

const resolvedExecutable = (
  executableName: string,
  path: string,
  metadata: Awaited<ReturnType<typeof stat>>,
): HarnessExecutableResolution => ({
  executable: {
    device: metadata.dev.toString(),
    executableName,
    inode: metadata.ino.toString(),
    path,
    sizeBytes: metadata.size.toString(),
  },
  state: "resolved",
});

const inspectExistingCandidate = async (
  candidatePath: string,
  executableName: string,
  symbolicLink: boolean,
): Promise<HarnessExecutableResolution> => {
  try {
    const resolvedPath = symbolicLink
      ? await realpath(candidatePath)
      : candidatePath;
    if (!isAbsolute(resolvedPath)) {
      return { executableName, reason: "path_unsafe", state: "blocked" };
    }
    const metadata = await stat(resolvedPath, { bigint: true });
    if (!metadata.isFile()) {
      return { executableName, reason: "path_unsafe", state: "blocked" };
    }
    await access(resolvedPath, constants.X_OK);
    return resolvedExecutable(executableName, resolvedPath, metadata);
  } catch (error) {
    return blockedResolution(executableName, error);
  }
};

const inspectCandidate = async (
  candidatePath: string,
  executableName: string,
): Promise<HarnessExecutableResolution | undefined> => {
  try {
    const metadata = await lstat(candidatePath);
    return await inspectExistingCandidate(
      candidatePath,
      executableName,
      metadata.isSymbolicLink(),
    );
  } catch (error) {
    return isNodeErrorCode(error, "ENOENT") || isNodeErrorCode(error, "ENOTDIR")
      ? undefined
      : blockedResolution(executableName, error);
  }
};

type ExecutableCandidate = {
  readonly executableName: string;
  readonly path: string;
};

const inspectCandidates = (
  candidates: readonly ExecutableCandidate[],
  runNativeFilesystemOperation: HarnessNativeFilesystemOperation,
  index = 0,
): Effect.Effect<HarnessExecutableResolution> => {
  const candidate = candidates[index];
  if (candidate === undefined) return Effect.succeed({ state: "not_found" });
  return runNativeFilesystemOperation(() =>
    inspectCandidate(candidate.path, candidate.executableName),
  ).pipe(
    Effect.flatMap((result) => {
      if (result.state === "saturated") {
        return Effect.succeed({ state: "not_found" as const });
      }
      return result.value === undefined
        ? inspectCandidates(candidates, runNativeFilesystemOperation, index + 1)
        : Effect.succeed(result.value);
    }),
  );
};

const runNativeFilesystemOperationDirect: HarnessNativeFilesystemOperation = <
  TValue,
>(
  operation: () => PromiseLike<TValue>,
) =>
  Effect.promise(operation).pipe(
    Effect.map((value) => ({ state: "settled" as const, value })),
  );

export const resolveHarnessExecutable = Effect.fn(
  "InstalledHarnessResolver.resolveExecutable",
)(function* (
  entry: Pick<InstalledHarnessCatalogEntry, "executableNames">,
  pathValue: string,
  runNativeFilesystemOperation: HarnessNativeFilesystemOperation = runNativeFilesystemOperationDirect,
): Effect.fn.Return<HarnessExecutableResolution> {
  const searchPath = parseHarnessSearchPath(pathValue);
  if (searchPath.state === "invalid") {
    return { reason: "path_invalid", state: "blocked" };
  }
  const candidates = searchPath.directories.flatMap((directory) =>
    entry.executableNames.map((executableName) => ({
      executableName,
      path: join(directory, executableName),
    })),
  );
  return yield* inspectCandidates(candidates, runNativeFilesystemOperation);
});
