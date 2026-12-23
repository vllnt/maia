import { lstat, realpath } from "node:fs/promises";

import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../errors/index.js";
import type { RegisteredProcessResourceLaunchRequest } from "../../contract/index.js";

const repositoryChangedError = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "repository_invalid",
    "The repository authority changed at the process launch boundary.",
  );

const verifyDirectory = Effect.fn("ProcessResourceManager.verifyDirectory")(
  function* (
    path: string,
    expected: { readonly device: string; readonly inode: string },
  ): Effect.fn.Return<void, NodeRuntimeError> {
    const [resolved, metadata] = yield* Effect.tryPromise({
      catch: repositoryChangedError,
      try: () => Promise.all([realpath(path), lstat(path, { bigint: true })]),
    });
    const owned =
      typeof process.getuid !== "function" ||
      metadata.uid === BigInt(process.getuid());
    if (
      resolved !== path ||
      !metadata.isDirectory() ||
      metadata.isSymbolicLink() ||
      !owned ||
      metadata.dev !== BigInt(expected.device) ||
      metadata.ino !== BigInt(expected.inode)
    ) {
      return yield* Effect.fail(repositoryChangedError());
    }
  },
);

export const verifyProcessLaunchAuthority = Effect.fn(
  "ProcessResourceManager.verifyLaunchAuthority",
)(function* (
  request: RegisteredProcessResourceLaunchRequest,
): Effect.fn.Return<void, NodeRuntimeError> {
  if (
    request.owner.kind !== "interactive-terminal" &&
    request.owner.kind !== "execution-command"
  ) {
    return;
  }
  const authority = request.repositoryAuthority;
  if (request.workingDirectory !== authority?.rootPath) {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "repository_invalid",
        "The managed process repository authority is unavailable.",
      ),
    );
  }
  yield* verifyDirectory(authority.rootPath, {
    device: authority.rootDevice,
    inode: authority.rootInode,
  });
  yield* verifyDirectory(authority.gitCommonDirectory, {
    device: authority.gitCommonDevice,
    inode: authority.gitCommonInode,
  });
});
