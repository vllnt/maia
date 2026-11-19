import type {
  ReachConfirmParameters,
  ReachConfirmResult,
  ReachPreviewParameters,
  ReachPreviewResult,
  ReachShowResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

export type ReachClient = {
  readonly confirmReach: (
    parameters: ReachConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ReachConfirmResult>;
  readonly previewReach: (
    parameters: ReachPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ReachPreviewResult>;
  readonly showReach: (
    options: LocalNodeRequestOptions,
  ) => Promise<ReachShowResult>;
};
