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
export { changeLinesOf, instructionsErrorOf } from "./model";
export type { ProjectSettingsProps } from "./slot";
export { ProjectSettings } from "./slot";
export {
  LinksReaderProvider,
  projectChange,
  projectLinkChange,
  ProjectReaderProvider,
  useProjectRead,
} from "./slot";
