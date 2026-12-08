export type {
  KnowledgeFile,
  LinkMachine,
  LinkRequest,
  LinkScope,
  LinksRead,
  LinksReader,
  LinkTag,
  ProjectGuard,
  ProjectLinks,
  ProjectRead,
  ProjectRequest,
  ProjectSetup,
} from "./model";
export { changeLinesOf, instructionsErrorOf } from "./rules";
export type { ProjectSettingsProps } from "./settings";
export { ProjectSettings } from "./settings";
export {
  LinksReaderProvider,
  projectChange,
  projectLinkChange,
  ProjectReaderProvider,
  useProjectRead,
} from "./slot";
