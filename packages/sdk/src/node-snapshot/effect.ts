import {
  nodeSnapshotCreateResultSchema,
  nodeSnapshotRestoreConfirmResultSchema,
  nodeSnapshotRestorePreviewResultSchema,
} from "@maiaos/protocol";

import type {
  EffectClient,
  LocalNodeEffectRequester,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { NodeSnapshotClient } from "./node-snapshot.js";

const requireSamePath = <TResult extends { readonly path: string }>(
  result: TResult,
  path: string,
): TResult => {
  if (result.path !== path)
    throw new MaiaClientError(
      "invalid_response",
      "The snapshot response named another file than the request.",
    );
  return result;
};

/** Parses a result with `schema` and refuses one that names another file. */
const atPath = <TResult extends { readonly path: string }>(
  schema: { readonly parse: (value: unknown) => TResult },
  path: string,
) => ({
  parse: (value: unknown): TResult =>
    requireSamePath(schema.parse(value), path),
});

/** A snapshot of the Node's store, the preview of its restore and its confirmation. */
export const makeNodeSnapshotOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<NodeSnapshotClient, MaiaClientError | TError> => ({
  confirmNodeSnapshotRestore: (parameters, options) =>
    request(
      { method: "node.snapshot.restore.confirm", parameters },
      atPath(nodeSnapshotRestoreConfirmResultSchema, parameters.path),
      options,
    ),
  createNodeSnapshot: (parameters, options) =>
    request(
      { method: "node.snapshot.create", parameters },
      atPath(nodeSnapshotCreateResultSchema, parameters.path),
      options,
    ),
  previewNodeSnapshotRestore: (parameters, options) =>
    request(
      { method: "node.snapshot.restore.preview", parameters },
      atPath(nodeSnapshotRestorePreviewResultSchema, parameters.path),
      options,
    ),
});
