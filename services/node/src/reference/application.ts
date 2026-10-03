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
 * The caller's folder through its symbolic links. A folder that no longer
 * exists keeps its missing tail below the nearest ancestor that does, so it
 * still maps to the registered folder that contained it. Folder defaults
 * are POSIX paths: on Windows the Node ignores the folder and uses the
 * selection.
 */
const resolvedPath = (path: string): Effect.Effect<string> =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const resolveFrom = (
      folder: string,
      rest: readonly string[],
    ): Effect.Effect<string> =>
      files.realPath(folder).pipe(
        Effect.map((real) => paths.join(real, ...rest)),
        Effect.catch(() => {
          const parent = paths.dirname(folder);
          return parent === folder
            ? Effect.succeed(paths.normalize(path))
            : resolveFrom(parent, [paths.basename(folder), ...rest]);
        }),
      );
    return yield* resolveFrom(paths.normalize(path), []);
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
