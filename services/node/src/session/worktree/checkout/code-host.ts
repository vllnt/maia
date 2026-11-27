import {
  hasControlCharacter,
  KNOWN_CODE_HOSTS,
  type WorkspaceCodeHostShowResult,
  workspaceCodeHostShowResultSchema,
} from "@maiaos/protocol";

const utf8 = new TextEncoder();

const isBounded = (value: string, maximumBytes: number): boolean =>
  value.length > 0 &&
  utf8.encode(value).byteLength <= maximumBytes &&
  !hasControlCharacter(value);

/** `[user@]host:path`, Git's scp-like form: no scheme, a colon before any slash. */
const SCP_LIKE = /^(?:[^@/]+@)?([^:/]+):(?!\/\/)(.+)$/u;
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//u;

type HostPath = { readonly host: string; readonly path: string };

const urlHostPath = (url: string): HostPath | undefined => {
  try {
    const value = new URL(url);
    return value.protocol === "file:"
      ? undefined
      : { host: value.hostname, path: value.pathname };
  } catch {
    return undefined;
  }
};

const scpHostPath = (url: string): HostPath | undefined => {
  const match = SCP_LIKE.exec(url);
  return match === null
    ? undefined
    : { host: match[1] ?? "", path: match[2] ?? "" };
};

/**
 * The host and repository path a remote URL names, the user name, password
 * and port dropped; none for a local path or a URL Maia cannot read. No other
 * part of the URL ever leaves this function.
 */
export const parseRemoteUrl = (
  url: string,
): undefined | { readonly host: string; readonly repository: string } => {
  const parsed = SCHEME.test(url) ? urlHostPath(url) : scpHostPath(url);
  if (parsed === undefined) return undefined;
  const host = parsed.host.toLowerCase();
  const repository = parsed.path
    .replaceAll(/^\/+|\/+$/gu, "")
    .replace(/\.git$/u, "");
  return isBounded(host, 255) && isBounded(repository, 1024)
    ? { host, repository }
    : undefined;
};

/** `git config --null --get-regexp` output as remote name to URL; a later URL wins, as in Git. */
export const parseRemoteUrls = (output: string): ReadonlyMap<string, string> =>
  new Map(
    output
      .split("\0")
      .filter((entry) => entry.includes("\n"))
      .map((entry) => {
        const newline = entry.indexOf("\n");
        return [
          entry.slice("remote.".length, newline - ".url".length),
          entry.slice(newline + 1),
        ] as const;
      }),
  );

/**
 * The code host of the remote the current branch's upstream uses, else
 * `origin`, else `unknown` with no remote. A host is a known kind by an exact
 * `KNOWN_CODE_HOSTS` row alone, so a self-hosted instance stays `unknown`.
 */
export const detectCodeHost = (input: {
  readonly remotes: ReadonlyMap<string, string>;
  readonly upstreamRemote?: string;
  readonly workspaceId: string;
}): WorkspaceCodeHostShowResult => {
  const remote = [input.upstreamRemote, "origin"].find(
    (name) => name !== undefined && input.remotes.has(name),
  );
  const parsed =
    remote === undefined
      ? undefined
      : parseRemoteUrl(input.remotes.get(remote) ?? "");
  const known = KNOWN_CODE_HOSTS.find(({ host }) => host === parsed?.host);
  return workspaceCodeHostShowResultSchema.parse({
    kind: known?.kind ?? "unknown",
    method: "workspace.code-host.show",
    ...(remote === undefined ? {} : { remote }),
    ...parsed,
    workspaceId: input.workspaceId,
  });
};
