import {
  sessionBaseRefSchema,
  sessionBranchNameSchema,
} from "@maiaos/protocol";

/**
 * Where a new normal Session works: this checkout, or a new worktree of its
 * own (`session.create` with `worktree`). An Agent's chat never offers it.
 */
export type PickerCheckout = "local" | "worktree";

/** The worktree fields a choice keeps, named as `session.create` names them. */
export type WorktreeChoice = {
  /** The branch, tag or commit the worktree starts from; absent reads as `HEAD`, this checkout's commit. */
  readonly baseRef?: string;
  /** The new branch, `maia/<name>`; absent lets the Node name it `maia/<Workspace id>`. */
  readonly branch?: string;
};

/** The base a new worktree takes when the person names none. */
export const WORKTREE_BASE = "HEAD";

/** Every branch Maia creates for a worktree starts with this. */
export const BRANCH_PREFIX = "maia/";

/** The branch field's text: the name after `maia/`. */
export const branchNameOf = (branch?: string): string =>
  branch?.startsWith(BRANCH_PREFIX) === true
    ? branch.slice(BRANCH_PREFIX.length)
    : (branch ?? "");

/** The branch a typed name gives; an empty field lets the Node name it. */
export const branchOf = (name: string): string | undefined =>
  name === "" ? undefined : `${BRANCH_PREFIX}${name}`;

/** The base a typed ref gives; an empty field keeps `HEAD`. */
export const baseRefOf = (text: string): string | undefined =>
  text === "" ? undefined : text;

/**
 * Why the Node would refuse the worktree a choice names, by the protocol's
 * own rules; absent when it fits. The composer holds a send while it shows.
 */
export const worktreeProblem = ({
  baseRef,
  branch,
}: WorktreeChoice): string | undefined => {
  if (baseRef !== undefined && !sessionBaseRefSchema.safeParse(baseRef).success)
    return "The base needs a branch, tag or commit name, without spaces or ranges";
  if (
    branch !== undefined &&
    !sessionBranchNameSchema.safeParse(branch).success
  )
    return "The branch name takes letters, digits, '-', '_' and inner dots";
  return undefined;
};

/** The `worktree` request of `session.create` for a choice. */
export const worktreeRequestOf = ({ baseRef, branch }: WorktreeChoice) => ({
  baseRef: baseRef ?? WORKTREE_BASE,
  ...(branch === undefined ? {} : { branch }),
});
