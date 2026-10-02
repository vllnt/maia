import { URL } from "node:url";

/**
 * One authenticated GitHub REST read, for CI tooling that finds an earlier
 * workflow run or artifact. Callers inject it, so tests need no network.
 * @typedef {(url: URL, token: string) => Promise<unknown>} FetchJson
 */

/** @type {FetchJson} */
export const fetchGitHubJson = async (url, token) => {
  const response = await globalThis.fetch(url, {
    headers: {
      ["Accept"]: "application/vnd.github+json",
      ["Authorization"]: `Bearer ${token}`,
      ["X-GitHub-Api-Version"]: "2022-11-28",
    },
    signal: globalThis.AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
  return /** @type {unknown} */ (await response.json());
};

/**
 * The REST URL of a repository path, from the Actions environment.
 * @param {Readonly<NodeJS.ProcessEnv>} environment @param {string} path
 */
export const repositoryApiUrl = (environment, path) =>
  new URL(
    `${environment.GITHUB_API_URL ?? "https://api.github.com"}/repos/${environment.GITHUB_REPOSITORY ?? ""}/${path}`,
  );
