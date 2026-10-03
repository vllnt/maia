import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type {
  LocalNodeRequestPayload,
  ReferenceResolveResult,
} from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";

import type { ReferenceStore } from "./store.js";

export type ReferenceRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: "reference.resolve" }
>;

/**
 * The caller's folder through its symbolic links; the Node matches a folder
 * that no longer resolves as the caller wrote it.
 */
const resolvedPath = (path: string): Effect.Effect<string> =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((files) => files.realPath(path)),
    Effect.orElseSucceed(() => path),
    Effect.provide(NodeFileSystem.layer),
  );

/** Resolves a reference, or the default Project or Workspace of a folder. */
export const executeReferenceRequest = Effect.fn("Reference.resolve")(
  function* (
    store: ReferenceStore,
    request: ReferenceRequest,
  ): Effect.fn.Return<ReferenceResolveResult, NodeRuntimeError> {
    const { path, ...query } = request.parameters;
    return yield* store.resolve(
      path === undefined
        ? query
        : { ...query, path: yield* resolvedPath(path) },
    );
  },
);
