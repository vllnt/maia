import {
  type LocalNodeCallResult,
  type LocalNodeClient,
  sourceControlCheckoutKey,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  cell,
  formatRows,
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import {
  CliArgumentError,
  parseOptions,
  requirePositionals,
} from "../command-line/input/index.js";
import type { CliNodeCall, CliNodeResult } from "../local-node/index.js";

import type { ProjectLookupCliDependencies } from "./lookup-client.js";

/** What proposals need of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: { readonly call?: CliNodeCall } & Partial<
    Pick<ProjectLookupCliDependencies, "discoverProjects">
  >;
};

type Discovered = Awaited<ReturnType<LocalNodeClient["discoverProjects"]>>;
type Folder = Discovered["repositories"][number];
type Listed = LocalNodeCallResult<"source-control.repositories.list">;

/** A provider repository, with the folder of its checkout when one is on the Node's machine. */
type Proposed = Listed["repositories"][number] & { readonly path?: string };

type Proposals = {
  readonly folders: readonly Folder[];
  readonly limited: boolean;
  readonly repositories: readonly Proposed[];
  readonly sourceControl: Pick<Listed, "limited" | "provider" | "state">;
};

const FOLDERS = {
  empty: "No Git repository on this machine that is not a Project yet.",
  headers: ["FOLDER", "REMOTE", "PATH"],
};
const REPOSITORIES = {
  empty: "No repository matched.",
  headers: ["REPOSITORY", "VISIBILITY", "PUSHED", "ON THIS MACHINE"],
};

const remoteOf = ({ remote }: Folder): string =>
  remote === undefined ? "-" : `${remote.host}/${remote.repository}`;

/** A folder matches when its name, path or remote holds the text, whatever its case. */
const folderMatches =
  (query: string | undefined) =>
  (folder: Folder): boolean =>
    query === undefined ||
    [folder.name, folder.path, remoteOf(folder)].some((text) =>
      text.toLowerCase().includes(query.toLowerCase()),
    );

/** The folder that holds each checkout on the Node's machine, by checkout key. */
const checkoutsOf = (discovered: Discovered): ReadonlyMap<string, string> =>
  new Map(
    discovered.repositories.flatMap(({ path, remote }) =>
      remote === undefined
        ? []
        : [[sourceControlCheckoutKey(remote.host, remote.repository), path]],
    ),
  );

/** The folders that match, and each listed repository with the folder that holds its checkout. */
export const proposalsOf = (
  discovered: Discovered,
  listed: Listed,
  query: string | undefined,
): Proposals => {
  const checkouts = checkoutsOf(discovered);
  return {
    folders: discovered.repositories.filter(folderMatches(query)),
    limited: discovered.limited,
    repositories: listed.repositories.map((repository) => {
      const path = checkouts.get(
        sourceControlCheckoutKey(repository.host, repository.name),
      );
      return path === undefined ? repository : { ...repository, path };
    }),
    sourceControl: {
      limited: listed.limited,
      provider: listed.provider,
      state: listed.state,
    },
  };
};

const folderRow = (folder: Folder): string =>
  [cell(folder.name), cell(remoteOf(folder)), cell(folder.path)].join("\t");

const repositoryRow = (repository: Proposed): string =>
  [
    cell(repository.name),
    repository.private ? "private" : "public",
    repository.pushedAt?.slice(0, 10) ?? "-",
    cell(repository.path ?? "-"),
  ].join("\t");

const proposalsText = (proposals: Proposals): string => {
  const { state } = proposals.sourceControl;
  const github =
    state === "ready"
      ? formatRows(proposals.repositories, repositoryRow, REPOSITORIES)
      : `GitHub is ${state}; maia source-control status names the fix.\n`;
  return [
    "On this machine\n",
    formatRows(proposals.folders, folderRow, FOLDERS),
    "\nGitHub\n",
    github,
    "\nAdd a folder with maia project register <path>.\n",
  ].join("");
};

const MAX_QUERY_BYTES = 256;

const readQuery = (tokens: readonly string[]): string | undefined => {
  const parsed = parseOptions(tokens, new Set(["--query"]));
  requirePositionals(parsed.positionals, 0);
  const query = parsed.options.get("--query")?.trim();
  if (query === "") throw new CliArgumentError("--query needs some text.");
  if (
    query !== undefined &&
    new TextEncoder().encode(query).byteLength > MAX_QUERY_BYTES
  )
    throw new CliArgumentError("--query takes at most 256 bytes.");
  return query;
};

/** Both reads as one answer: the first refusal, or the proposals. */
const combined = (
  discovered: CliNodeResult<Discovered>,
  listed: CliNodeResult<Listed>,
  query: string | undefined,
): CliNodeResult<Proposals> => {
  if (!discovered.ok) return discovered;
  if (!listed.ok) return listed;
  return {
    ok: true,
    value: proposalsOf(discovered.value, listed.value, query),
  };
};

/**
 * `maia project propose [--query <text>]`: what could become a Project, in
 * one list. The Git repositories on the Node's machine that are no Project
 * yet, and the GitHub repositories the host's signed-in `gh` reaches, each
 * with the folder of its checkout when the machine has one. With text, the
 * folders and repositories whose name holds it. It changes nothing.
 */
export const runProjectPropose = (
  tokens: readonly string[],
  context: CommandContext,
) => {
  const query = readQuery(tokens);
  const { call, discoverProjects } = context.dependencies;
  if (call === undefined || discoverProjects === undefined)
    return Effect.die(new Error("Missing the typed Node call."));
  const reads = [
    discoverProjects({}),
    call(
      "source-control.repositories.list",
      query === undefined ? {} : { query },
    ),
  ] as const;
  return Effect.map(
    Effect.all(reads, { concurrency: 2 }),
    ([discovered, listed]) =>
      writeNodeResult(combined(discovered, listed, query), context, {
        toResult: (value: Proposals) => ({
          command: "project.propose" as const,
          result: value,
        }),
        toText: ({ result }) => proposalsText(result),
      }),
  );
};
