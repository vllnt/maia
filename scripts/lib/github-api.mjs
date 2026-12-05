import console from "node:console";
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

const pullRequestReference = /^refs\/pull\/(\d+)\/merge$/u;

/**
 * The description of the pull request a run tests, read from the API on each
 * run, so a rerun after an edit sees the new text.
 * @param {Readonly<NodeJS.ProcessEnv>} environment @param {FetchJson} fetchJson
 * @returns {Promise<string>}
 */
export const readPullRequestDescription = async (environment, fetchJson) => {
  const number = pullRequestReference.exec(environment.GITHUB_REF ?? "")?.[1];
  if (number === undefined) {
    throw new Error("GITHUB_REF is not refs/pull/<number>/merge");
  }
  const token = environment.GITHUB_TOKEN ?? "";
  if (token === "") throw new Error("GITHUB_TOKEN is not set");
  const pull = await fetchJson(
    repositoryApiUrl(environment, `pulls/${number}`),
    token,
  );
  const body =
    typeof pull === "object" && pull !== null && "body" in pull
      ? pull.body
      : undefined;
  if (body === null) return "";
  if (typeof body !== "string") {
    throw new TypeError("the answer has no text in its body field");
  }
  return body;
};

/**
 * The description whose last paragraph may accept a change, for the growth
 * and metrics checks: empty outside a pull request (a merge group and a push
 * read the squash message instead). A description it cannot read is empty
 * too, with a warning, so the commits' trailers alone accept: it fails
 * closed.
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 * @param {FetchJson} [fetchJson]
 * @param {(line: string) => void} [warn]
 * @returns {Promise<string>}
 */
export const acceptingDescription = async (
  environment,
  fetchJson = fetchGitHubJson,
  warn = console.warn,
) => {
  if (!pullRequestReference.test(environment.GITHUB_REF ?? "")) {
    return "";
  }
  try {
    return await readPullRequestDescription(environment, fetchJson);
  } catch (error) {
    const reason = (error instanceof Error ? error.message : String(error))
      .replaceAll("%", "%25")
      .replaceAll("\r", "%0D")
      .replaceAll("\n", "%0A");
    warn(
      `::warning::Cannot read the pull request description (${reason}); only commit trailers accept.`,
    );
    return "";
  }
};
