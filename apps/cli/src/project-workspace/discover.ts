import type { LocalNodeClient } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  cell,
  formatRows,
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import { CliArgumentError, parseOptions } from "../command-line/input/index.js";

import type { ProjectLookupCliDependencies } from "./lookup-client.js";

/** What discovery needs of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: Partial<
    Pick<ProjectLookupCliDependencies, "discoverProjects">
  >;
};

type Discovered = Awaited<ReturnType<LocalNodeClient["discoverProjects"]>>;
type Repository = Discovered["repositories"][number];

const MAX_ROOTS = 8;

const TABLE = {
  empty: "No Git repository found that is not a Project yet.",
  headers: ["NAME", "BRANCH", "ACTIVITY", "REMOTE", "PATH"],
};

const row = (repository: Repository): string =>
  [
    cell(repository.name),
    cell(repository.branch ?? "-"),
    repository.lastActivityAt?.slice(0, 10) ?? "-",
    repository.remote === undefined
      ? "-"
      : cell(`${repository.remote.host}/${repository.remote.repository}`),
    cell(repository.path),
  ].join("\t");

const summary = (result: Discovered): string => {
  const looked = result.roots
    .map(({ path, state }) => `${cell(path)} (${state})`)
    .join(", ");
  const bound = result.limited
    ? " A bound stopped the search; run it again or name a narrower folder."
    : "";
  return `Looked in ${looked} in ${String(result.elapsedMilliseconds)} ms.${bound}\n`;
};

/** The folders named on the command line, each absolute: they are folders of the Node's machine. */
const readRoots = (tokens: readonly string[]) => {
  const { positionals } = parseOptions(tokens, new Set());
  if (positionals.length > MAX_ROOTS)
    throw new CliArgumentError(`Name at most ${String(MAX_ROOTS)} folders.`);
  if (positionals.some((path) => !path.startsWith("/")))
    throw new CliArgumentError(
      "Each folder must be an absolute path on the Node's machine.",
    );
  return positionals.length === 0 ? {} : { roots: positionals };
};

/**
 * `maia project discover [<folder>...]`: the Git repositories in the code
 * folders of the Node's machine that are no Project yet, the latest
 * activity first. It changes nothing; `maia project register <path>` adds
 * one.
 */
export const runProjectDiscover = (
  tokens: readonly string[],
  context: CommandContext,
) => {
  const input = readRoots(tokens);
  const { discoverProjects } = context.dependencies;
  if (discoverProjects === undefined)
    return Effect.die(new Error("Missing the Node's project discovery."));
  return Effect.map(discoverProjects(input), (result) =>
    writeNodeResult(result, context, {
      toResult: (value: Discovered) => ({
        command: "project.discover" as const,
        result: value,
      }),
      toText: ({ result: value }) =>
        formatRows(value.repositories, row, TABLE) + summary(value),
    }),
  );
};
