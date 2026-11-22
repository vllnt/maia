import type {
  NodeUpdatePauseParameters,
  NodeUpdatePauseResult,
  NodeUpdateResumeParameters,
  NodeUpdateResumeResult,
  NodeUpdateRollbackConfirmParameters,
  NodeUpdateRollbackConfirmResult,
  NodeUpdateRollbackPreviewParameters,
  NodeUpdateRollbackPreviewResult,
  NodeUpdateShowResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

export type NodeUpdateClient = {
  readonly confirmNodeUpdateRollback: (
    parameters: NodeUpdateRollbackConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<NodeUpdateRollbackConfirmResult>;
  readonly pauseNodeUpdate: (
    parameters: NodeUpdatePauseParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<NodeUpdatePauseResult>;
  readonly previewNodeUpdateRollback: (
    parameters: NodeUpdateRollbackPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<NodeUpdateRollbackPreviewResult>;
  readonly resumeNodeUpdate: (
    parameters: NodeUpdateResumeParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<NodeUpdateResumeResult>;
  readonly showNodeUpdate: (
    options: LocalNodeRequestOptions,
  ) => Promise<NodeUpdateShowResult>;
};
