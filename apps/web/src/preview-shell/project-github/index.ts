export { ProjectGithub, type ProjectGithubProps } from "./github";
export type {
  GithubAccessAnswer,
  GithubAccessRead,
  GithubDraft,
  GithubItem,
  GithubKind,
  GithubList,
  GithubListRead,
  GithubQuery,
  GithubWorkspaceRead,
  MoreState,
} from "./model";
export {
  agoText,
  appendPage,
  DEFAULT_QUERY,
  queryKeyOf,
  refreshErrorText,
} from "./model";
export {
  type GithubReader,
  GithubReaderProvider,
  useGithubReader,
} from "./slot";
