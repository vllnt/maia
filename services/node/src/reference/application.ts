import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import type {
  LocalNodeRequestPayload,
  ReferenceResolveResult,
} from "@maiaos/protocol";
import { Effect, FileSystem, Path } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";

import type { ReferenceStore } from "./store.js";

export type ReferenceRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: "reference.resolve" }
>;

/**
 * The caller's folder through its symbolic links; the Node matches a folder
 * that no longer resolves in its normalized form. Folder defaults are POSIX
 * paths: on Windows the Node ignores the folder and uses the selection.
 */
const resolvedPath = (path: string): Effect.Effect<string> =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    return yield* files
      .realPath(path)
      .pipe(Effect.orElseSucceed(() => paths.normalize(path)));
  }).pipe(Effect.provide([NodeFileSystem.layer, NodePath.layer]));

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
