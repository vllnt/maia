export type {
  KnowledgeFile,
  ProjectGuard,
  ProjectRead,
  ProjectRequest,
  ProjectSetup,
} from "./model";
export { changeLinesOf, instructionsErrorOf } from "./rules";
export type { ProjectSettingsProps } from "./settings";
export { ProjectSettings } from "./settings";
export { projectChange, ProjectReaderProvider, useProjectRead } from "./slot";
