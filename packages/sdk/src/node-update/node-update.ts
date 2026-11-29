import type {
  NodeUpdateApplyConfirmParameters,
  NodeUpdateApplyConfirmResult,
  NodeUpdateApplyPreviewParameters,
  NodeUpdateApplyPreviewResult,
  NodeUpdateCheckResult,
  NodeUpdatePauseParameters,
  NodeUpdatePauseResult,
  NodeUpdatePolicyGetResult,
  NodeUpdatePolicySetParameters,
  NodeUpdatePolicySetResult,
  NodeUpdateResumeParameters,
  NodeUpdateResumeResult,
  NodeUpdateRollbackConfirmParameters,
  NodeUpdateRollbackConfirmResult,
  NodeUpdateRollbackPreviewParameters,
  NodeUpdateRollbackPreviewResult,
  NodeUpdateShowResult,
  NodeUpdateStatusResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

export type NodeUpdateClient = {
  readonly checkNodeUpdate: (
    options: LocalNodeRequestOptions,
  ) => Promise<NodeUpdateCheckResult>;
  readonly confirmNodeUpdateApply: (
    parameters: NodeUpdateApplyConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<NodeUpdateApplyConfirmResult>;
  readonly confirmNodeUpdateRollback: (
    parameters: NodeUpdateRollbackConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<NodeUpdateRollbackConfirmResult>;
  readonly getNodeUpdatePolicy: (
    options: LocalNodeRequestOptions,
  ) => Promise<NodeUpdatePolicyGetResult>;
  readonly pauseNodeUpdate: (
    parameters: NodeUpdatePauseParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<NodeUpdatePauseResult>;
  readonly previewNodeUpdateApply: (
    parameters: NodeUpdateApplyPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<NodeUpdateApplyPreviewResult>;
  readonly previewNodeUpdateRollback: (
    parameters: NodeUpdateRollbackPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<NodeUpdateRollbackPreviewResult>;
  readonly resumeNodeUpdate: (
    parameters: NodeUpdateResumeParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<NodeUpdateResumeResult>;
  readonly setNodeUpdatePolicy: (
    parameters: NodeUpdatePolicySetParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<NodeUpdatePolicySetResult>;
  readonly showNodeUpdate: (
    options: LocalNodeRequestOptions,
  ) => Promise<NodeUpdateShowResult>;
  /** Whether an update can restart this Node now, the Sessions that block it and what the updater waits for. */
  readonly showNodeUpdateStatus: (
    options: LocalNodeRequestOptions,
  ) => Promise<NodeUpdateStatusResult>;
};
