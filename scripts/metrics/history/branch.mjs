/** A merge group's queue branch: `gh-readonly-queue/<base>/pr-<n>-<sha>`. */
const queueBranchPattern = /^gh-readonly-queue\/(.+)\/pr-\d+-[0-9a-f]{40}$/u;

/**
 * The branch whose passing pushes make the baseline: the base branch of a
 * pull request (GitHub sets the variable empty elsewhere) or of a merge
 * group (named in its queue branch), else the branch itself.
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 */
export const comparedBranch = (environment) => {
  const reference = environment.GITHUB_REF_NAME ?? "";
  const queueBase =
    environment.GITHUB_EVENT_NAME === "merge_group"
      ? queueBranchPattern.exec(reference)?.[1]
      : undefined;
  return (
    [environment.GITHUB_BASE_REF, queueBase, reference].find(
      (name) => name !== undefined && name !== "",
    ) ?? ""
  );
};
