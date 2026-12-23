import {
  type CommandName,
  type ExecutableFacts,
  type ExecutorFacts,
  type ExecutorName,
  SYSTEM_PATH,
} from "./facts.js";
import { reason } from "./failures.js";

/** One executor as the plan pins it; an unavailable one says why. */
export type PinnedExecutor = {
  readonly executor: ExecutorName;
  readonly interpreter?: { readonly path: string; readonly sha256: string };
  readonly path?: string;
  readonly realPath?: string;
  readonly reason?: string;
  readonly sha256?: string;
  readonly source: "discovered" | "override";
  readonly state: "available" | "unavailable";
};

export const directoryOf = (path: string): string =>
  path.slice(0, Math.max(1, path.lastIndexOf("/")));

export type Candidate = {
  readonly command: CommandName;
  readonly executor: ExecutorName;
  readonly facts: ExecutableFacts;
};

export const unavailable = (
  candidate: Candidate,
  why: string,
  path?: string,
): PinnedExecutor => ({
  executor: candidate.executor,
  reason: reason(why),
  source: candidate.facts.source,
  state: "unavailable",
  ...(path === undefined ? {} : { path }),
});

export const available = (candidate: Candidate) => {
  const binary = candidate.facts.binary;
  return binary?.ok === true ? binary : undefined;
};

/** What each directory of the planned PATH holds, as far as the probe saw. */
export const namesFor = (
  facts: ExecutorFacts,
  directory: string,
): readonly string[] => {
  const own = Object.values(facts.executables)
    .map((executable) => executable.binary)
    .find(
      (binary) => binary?.ok === true && directoryOf(binary.path) === directory,
    );
  return own?.ok === true ? own.names : (facts.systemNames[directory] ?? []);
};

export const isSystem = (directory: string): boolean =>
  SYSTEM_PATH.includes(directory);

export const pinnedDirectories = (
  candidates: readonly Candidate[],
): readonly string[] => [
  ...new Set(
    candidates
      .map((candidate) => available(candidate))
      .filter((binary) => binary !== undefined)
      .map((binary) => directoryOf(binary.path))
      .filter((directory) => !isSystem(directory)),
  ),
];
