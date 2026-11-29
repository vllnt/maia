import {
  type NodeUpdateApplyConfirmParameters,
  nodeUpdateApplyConfirmResultSchema,
  type NodeUpdateApplyPreviewParameters,
  nodeUpdateApplyPreviewResultSchema,
  nodeUpdateCheckResultSchema,
  type NodeUpdatePauseParameters,
  nodeUpdatePauseResultSchema,
  nodeUpdatePolicyGetResultSchema,
  type NodeUpdatePolicySetParameters,
  nodeUpdatePolicySetResultSchema,
  nodeUpdateResumeResultSchema,
  type NodeUpdateRollbackConfirmParameters,
  nodeUpdateRollbackConfirmResultSchema,
  type NodeUpdateRollbackPreviewParameters,
  nodeUpdateRollbackPreviewResultSchema,
  nodeUpdateShowResultSchema,
  nodeUpdateStatusResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { NodeUpdateClient } from "./node-update.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The update response did not match the request.",
    );
};

const parsePause = (value: unknown, input: NodeUpdatePauseParameters) => {
  const result = nodeUpdatePauseResultSchema.parse(value);
  requireMatch(result.reason === input.reason);
  return result;
};

const parsePolicySet = (
  value: unknown,
  input: NodeUpdatePolicySetParameters,
) => {
  const result = nodeUpdatePolicySetResultSchema.parse(value);
  requireMatch(
    result.value === input.value &&
      BigInt(result.revision) === BigInt(input.revision) + 1n,
  );
  return result;
};

const parsePreview = (
  value: unknown,
  input: NodeUpdateRollbackPreviewParameters,
) => {
  const result = nodeUpdateRollbackPreviewResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId && result.node === input.node,
  );
  return result;
};

const parseConfirm = (
  value: unknown,
  input: NodeUpdateRollbackConfirmParameters,
) => {
  const result = nodeUpdateRollbackConfirmResultSchema.parse(value);
  requireMatch(
    result.node === input.node &&
      result.from === input.from &&
      BigInt(result.revision) === BigInt(input.revision) + 1n,
  );
  return result;
};

const parseApplyPreview = (
  value: unknown,
  input: NodeUpdateApplyPreviewParameters,
) => {
  const result = nodeUpdateApplyPreviewResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId && result.node === input.node,
  );
  return result;
};

const parseApplyConfirm = (
  value: unknown,
  input: NodeUpdateApplyConfirmParameters,
) => {
  const result = nodeUpdateApplyConfirmResultSchema.parse(value);
  requireMatch(
    result.node === input.node &&
      result.from === input.from &&
      result.to === input.to &&
      BigInt(result.revision) === BigInt(input.revision) + 1n,
  );
  return result;
};

type Operations<TError> = EffectClient<
  NodeUpdateClient,
  MaiaClientError | TError
>;

/** The update a person previews, then confirms: the updater installs the release it found on the next run. */
const applyOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<
  Operations<TError>,
  "confirmNodeUpdateApply" | "previewNodeUpdateApply"
> => ({
  confirmNodeUpdateApply: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "node.update.apply.confirm", parameters },
        { parse: (value) => parseApplyConfirm(value, parameters) },
        options,
      ),
      options,
    ),
  previewNodeUpdateApply: (parameters, options) =>
    request(
      { method: "node.update.apply.preview", parameters },
      { parse: (value) => parseApplyPreview(value, parameters) },
      options,
    ),
});

/** The rollback a person previews, then confirms, and the read of what the updater holds. */
const rollbackOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<
  Operations<TError>,
  "confirmNodeUpdateRollback" | "previewNodeUpdateRollback" | "showNodeUpdate"
> => ({
  confirmNodeUpdateRollback: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "node.update.rollback.confirm", parameters },
        { parse: (value) => parseConfirm(value, parameters) },
        options,
      ),
      options,
    ),
  previewNodeUpdateRollback: (parameters, options) =>
    request(
      { method: "node.update.rollback.preview", parameters },
      { parse: (value) => parsePreview(value, parameters) },
      options,
    ),
  showNodeUpdate: (options) =>
    request(
      { method: "node.update.show", parameters: {} },
      nodeUpdateShowResultSchema,
      options,
    ),
});

/** The pause and the resume. */
const pauseOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<Operations<TError>, "pauseNodeUpdate" | "resumeNodeUpdate"> => ({
  pauseNodeUpdate: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "node.update.pause", parameters },
        { parse: (value) => parsePause(value, parameters) },
        options,
      ),
      options,
    ),
  resumeNodeUpdate: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "node.update.resume", parameters },
        nodeUpdateResumeResultSchema,
        options,
      ),
      options,
    ),
});

/** The check of what the updater found, and the update policy it applies. */
const policyOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<
  Operations<TError>,
  "checkNodeUpdate" | "getNodeUpdatePolicy" | "setNodeUpdatePolicy"
> => ({
  checkNodeUpdate: (options) =>
    request(
      { method: "node.update.check", parameters: {} },
      nodeUpdateCheckResultSchema,
      options,
    ),
  getNodeUpdatePolicy: (options) =>
    request(
      { method: "node.update.policy.get", parameters: {} },
      nodeUpdatePolicyGetResultSchema,
      options,
    ),
  setNodeUpdatePolicy: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "node.update.policy.set", parameters },
        { parse: (value) => parsePolicySet(value, parameters) },
        options,
      ),
      options,
    ),
});

/** The updater on the Node's machine; a mutation with an unknown outcome reports `outcome_unknown`. */
export const makeNodeUpdateOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Operations<TError> => ({
  ...applyOperations(request),
  ...pauseOperations(request),
  ...policyOperations(request),
  ...rollbackOperations(request),
  showNodeUpdateStatus: (options) =>
    request(
      { method: "node.update.status", parameters: {} },
      nodeUpdateStatusResultSchema,
      options,
    ),
});
