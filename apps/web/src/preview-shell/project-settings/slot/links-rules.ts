/** Pure rules of the Links section; `links-rules.test.ts` holds each one. */

import { isProjectLinkFolderPath } from "@maiaos/protocol";

import type { LinkMachine, LinkTag } from "../model";

type Folder = Extract<LinkTag, { readonly kind: "folder" }>;
type Repo = Extract<LinkTag, { readonly kind: "repo" }>;

/** One machine's folder links, in the order the merge gave them. */
export type MachineFolders = {
  readonly folders: readonly Folder[];
  readonly machine: LinkMachine;
};

/** The repository links, each with every Node that holds it. */
export const reposOf = (tags: readonly LinkTag[]): readonly Repo[] =>
  tags.filter((tag): tag is Repo => tag.kind === "repo");

/**
 * The folder links grouped by machine, in the order the machines answered
 * (the page's own first); a machine with no folder link has no group.
 */
export const foldersByMachine = (
  tags: readonly LinkTag[],
  machines: readonly LinkMachine[],
): readonly MachineFolders[] =>
  machines.flatMap((machine) => {
    const folders = tags.filter(
      (tag): tag is Folder =>
        tag.kind === "folder" && tag.holder.node === machine.key,
    );
    return folders.length === 0 ? [] : [{ folders, machine }];
  });

/** A machine's name from its key; the key itself for one the read no longer lists. */
export const machineLabelOf = (
  machines: readonly LinkMachine[],
  key: string,
): string => machines.find((machine) => machine.key === key)?.label ?? key;

/** Whether the Project already links `owner/name` on `host`, on any machine. */
export const isRepoLinked = (
  tags: readonly LinkTag[],
  host: string,
  repository: string,
): boolean =>
  reposOf(tags).some(
    (tag) =>
      tag.host === host.toLowerCase() &&
      tag.repository.toLowerCase() === repository.toLowerCase(),
  );

/**
 * Why the page cannot link a typed folder yet, or nothing: the field takes
 * an absolute path in the protocol's normal form, and the machine's Node
 * checks that the folder is there.
 */
export const folderProblemOf = (path: string): string | undefined => {
  const text = path.trim();
  if (text === "") return "Type the folder's absolute path.";
  if (!text.startsWith("/") || text === "/")
    return "Type an absolute path such as /srv/work/design.";
  if (!isProjectLinkFolderPath(text))
    return "Write the path without a trailing /, an empty part, . or ..";
  return undefined;
};
