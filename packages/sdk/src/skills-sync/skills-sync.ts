import type {
  SkillsSyncConfirmParameters,
  SkillsSyncConfirmResult,
  SkillsSyncPreviewParameters,
  SkillsSyncPreviewResult,
  SkillsSyncShowParameters,
  SkillsSyncShowResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

export type SkillsSyncClient = {
  readonly confirmSkillsSync: (
    parameters: SkillsSyncConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SkillsSyncConfirmResult>;
  readonly previewSkillsSync: (
    parameters: SkillsSyncPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SkillsSyncPreviewResult>;
  readonly showSkillsSync: (
    parameters: SkillsSyncShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SkillsSyncShowResult>;
};
