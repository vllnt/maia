import {
  type ProjectLinkRecord,
  type ProjectLinksListResult,
  sourceControlCheckoutKey,
} from "@maiaos/protocol";

/** One Node's answer to `project.links.list`; `node` is the client's own name for that Node. */
export type ProjectLinksAnswer = {
  readonly node: string;
  readonly result: ProjectLinksListResult;
};

/** Where a merged link lives: the Node that holds it, and its ID and revision there. */
export type ProjectLinkHolder = {
  readonly linkId: string;
  readonly node: string;
  readonly revision: string;
};

type RepoTag = {
  readonly holders: readonly ProjectLinkHolder[];
  readonly host: string;
  readonly key: string;
  readonly kind: "repo";
  readonly repository: string;
};

type FolderTag = {
  readonly holder: ProjectLinkHolder;
  readonly key: string;
  readonly kind: "folder";
  readonly label?: string;
  readonly path: string;
};

/**
 * One linked repository or folder across a client's Nodes, the shape a chat
 * input offers as an `@` tag. `key` is stable across reads: a repository's
 * is its lower-cased `host/owner/name`, so the same repository linked on two
 * Nodes is one tag held twice; a folder's names its Node, since a folder
 * belongs to one machine and its own Node alone resolves it.
 */
export type ProjectLinkTag = FolderTag | RepoTag;

const byKey = (left: ProjectLinkTag, right: ProjectLinkTag): number =>
  left.key.localeCompare(right.key, "en");

const folderTag = (
  holder: ProjectLinkHolder,
  target: Extract<ProjectLinkRecord["target"], { kind: "folder" }>,
): FolderTag => ({
  holder,
  key: `folder:${holder.node}:${target.path}`,
  kind: "folder",
  ...(target.label === undefined ? {} : { label: target.label }),
  path: target.path,
});

/** Adds one holder to the repository's tag, the first spelling kept. */
const holdRepo = (
  repos: ReadonlyMap<string, RepoTag>,
  holder: ProjectLinkHolder,
  target: Extract<ProjectLinkRecord["target"], { kind: "repo" }>,
): RepoTag => {
  const key = `repo:${sourceControlCheckoutKey(target.host, target.repository)}`;
  const held = repos.get(key);
  return {
    holders: [...(held?.holders ?? []), holder],
    host: held?.host ?? target.host,
    key,
    kind: "repo",
    repository: held?.repository ?? target.repository,
  };
};

const requireOneProject = (answers: readonly ProjectLinksAnswer[]): void => {
  const [first] = answers;
  if (
    answers.some(
      ({ result }) =>
        result.projectId !== first?.result.projectId ||
        result.containerId !== first.result.containerId,
    )
  )
    throw new TypeError("Merge the links of one Project at a time.");
};

/**
 * Merges each Node's answer for one Project into tags: repositories first,
 * then folders, each by key. A client merges (D-228); a Node never reads or
 * relays another Node's links. Answers for two Projects or Workspaces are a
 * caller error and throw.
 */
export const mergeProjectLinks = (
  answers: readonly ProjectLinksAnswer[],
): readonly ProjectLinkTag[] => {
  requireOneProject(answers);
  const repos = new Map<string, RepoTag>();
  const folders: FolderTag[] = [];
  answers.forEach(({ node, result }) => {
    result.items.forEach(({ linkId, revision, target }) => {
      const holder = { linkId, node, revision };
      if (target.kind === "folder") folders.push(folderTag(holder, target));
      else {
        const tag = holdRepo(repos, holder, target);
        repos.set(tag.key, tag);
      }
    });
  });
  return [...[...repos.values()].toSorted(byKey), ...folders.toSorted(byKey)];
};
