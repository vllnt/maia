import {
  nodeSnapshotCreateResultSchema,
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

/** A snapshot of the Node's store and the preview of its restore. */
export const makeNodeSnapshotOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<NodeSnapshotClient, MaiaClientError | TError> => ({
  createNodeSnapshot: (parameters, options) =>
    request(
      { method: "node.snapshot.create", parameters },
      {
        parse: (value) =>
          requireSamePath(
            nodeSnapshotCreateResultSchema.parse(value),
            parameters.path,
          ),
      },
      options,
    ),
  previewNodeSnapshotRestore: (parameters, options) =>
    request(
      { method: "node.snapshot.restore.preview", parameters },
      {
        parse: (value) =>
          requireSamePath(
            nodeSnapshotRestorePreviewResultSchema.parse(value),
            parameters.path,
          ),
      },
      options,
    ),
});
