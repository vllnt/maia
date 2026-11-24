import {
  CliArgumentError,
  type ParsedOptions,
  parseOptions,
  readExpectedRevision,
  requirePositionals,
} from "../command-line/input/index.js";

const PROJECT = "--project";

/** What `maia project instructions set` takes besides its confirmation flags. */
export const SET_OPTIONS: ReadonlySet<string> = new Set([
  "--command-id",
  "--expected-revision",
  "--file",
  PROJECT,
]);

const projectOf = (options: ReadonlyMap<string, string>): string => {
  const projectId = options.get(PROJECT);
  if (projectId === undefined)
    throw new CliArgumentError(`Option '${PROJECT}' is required.`);
  return projectId;
};

/** `project instructions show --project <project-id>`. */
export const readInstructionsShow = (tokens: readonly string[]) => {
  const { options, positionals } = parseOptions(tokens, new Set([PROJECT]));
  requirePositionals(positionals, 0);
  return { projectId: projectOf(options) };
};

/**
 * What `project instructions set` names besides its text. A retry with
 * `--command-id` must name the revision of its first attempt: a revision read
 * again would be the one that attempt wrote, and the Node would refuse the
 * retry as other input.
 */
export const readInstructionsSet = (parsed: ParsedOptions) => {
  requirePositionals(parsed.positionals, 0);
  const { options } = parsed;
  const revision = options.get("--expected-revision");
  if (revision === undefined && options.has("--command-id"))
    throw new CliArgumentError(
      "Option '--command-id' needs '--expected-revision' with the revision of the first attempt.",
    );
  return {
    commandId: options.get("--command-id"),
    file: options.get("--file"),
    projectId: projectOf(options),
    revision:
      revision === undefined ? undefined : readExpectedRevision(revision),
  };
};
