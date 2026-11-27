import {
  type WorkspaceBranchesListParameters,
  type WorkspaceBranchesListResult,
  workspaceBranchesListResultSchema,
} from "@maiaos/protocol";

/** One branch ref as `for-each-ref` printed it, with its full ref name. */
export type BranchReference = WorkspaceBranchesListResult["items"][number] & {
  readonly ref: string;
  readonly upstreamRemote?: string;
};

export const BRANCH_PREFIXES = {
  local: "refs/heads/",
  remote: "refs/remotes/",
} as const;

const isoFromSeconds = (seconds: string): string | undefined =>
  /^\d+$/u.test(seconds)
    ? new Date(Number(seconds) * 1000).toISOString()
    : undefined;

const nonEmpty = (value: string | undefined): string | undefined =>
  value === "" ? undefined : value;

/** One line: ref, object, committer date, upstream, upstream remote, HEAD mark, symref. */
const branchReference = (line: string): BranchReference | undefined => {
  const [ref = "", revision = "", date = "", upstream, remote, head, symref] =
    line.split("\0");
  if (symref !== "" || !/^[a-f0-9]{40,64}$/u.test(revision)) return undefined;
  const kind = ref.startsWith(BRANCH_PREFIXES.local) ? "local" : "remote";
  const committedAt = isoFromSeconds(date);
  const tracked = nonEmpty(upstream);
  const trackedRemote = nonEmpty(remote);
  return {
    ...(committedAt === undefined ? {} : { committedAt }),
    current: head === "*",
    headRevision: revision,
    kind,
    name: ref.slice(BRANCH_PREFIXES[kind].length),
    ref,
    ...(tracked === undefined ? {} : { upstream: tracked }),
    ...(trackedRemote === undefined ? {} : { upstreamRemote: trackedRemote }),
  };
};

const byReference = (left: BranchReference, right: BranchReference): number => {
  if (left.ref === right.ref) return 0;
  return left.ref < right.ref ? -1 : 1;
};

/** The branches a `for-each-ref` listing names, in ref-name order; a symbolic ref such as `origin/HEAD` is none. */
export const parseBranchReferences = (
  output: string,
): readonly BranchReference[] =>
  output
    .split("\n")
    .filter((line) => line.length > 0)
    .flatMap((line) => branchReference(line) ?? [])
    .toSorted(byReference);

const matches =
  (parameters: Omit<WorkspaceBranchesListParameters, "workspaceId">) =>
  (branch: BranchReference): boolean => {
    const query = parameters.query?.toLowerCase();
    return (
      (parameters.kind === undefined ||
        parameters.kind === "all" ||
        parameters.kind === branch.kind) &&
      (query === undefined || branch.name.toLowerCase().includes(query)) &&
      (parameters.afterCursor === undefined ||
        branch.ref > parameters.afterCursor)
    );
  };

/** One page after the cursor, filtered by kind and query; the cursor is the page's last full ref name. */
export const branchPage = (
  branches: readonly BranchReference[],
  parameters: Omit<WorkspaceBranchesListParameters, "workspaceId">,
): WorkspaceBranchesListResult => {
  const matching = branches.filter(matches(parameters));
  const page = matching.slice(0, parameters.limit);
  const last = page.at(-1);
  return workspaceBranchesListResultSchema.parse({
    items: page.map(({ ref: _ref, upstreamRemote: _remote, ...item }) => item),
    method: "workspace.branches.list",
    ...(matching.length > page.length && last !== undefined
      ? { nextCursor: last.ref }
      : {}),
  });
};
