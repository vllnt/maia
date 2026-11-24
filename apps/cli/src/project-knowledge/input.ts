import {
  CliArgumentError,
  type ParsedOptions,
  readRevisionOption,
  requirePositionals,
} from "../command-line/input/index.js";

/** What `maia project knowledge add` and `rm` take besides their confirmation flags. */
export const KNOWLEDGE_CHANGE_OPTIONS: ReadonlySet<string> = new Set([
  "--command-id",
  "--expected-revision",
]);

/** The Project and the names a change acts on: local files for an add, stored paths for a removal. */
export type KnowledgeChangeInput = {
  readonly commandId?: string;
  readonly expectedRevision?: string;
  readonly names: readonly string[];
  readonly projectId: string;
};

/**
 * A retry with `--command-id` must name the revision of its first attempt: a
 * revision read again would be the one that attempt wrote, and the Node would
 * refuse the retry as other input.
 */
const optionalRevision = (
  options: ReadonlyMap<string, string>,
): string | undefined => {
  const value = options.get("--expected-revision");
  if (value === undefined && options.has("--command-id"))
    throw new CliArgumentError(
      "Option '--command-id' needs '--expected-revision' with the revision of the first attempt.",
    );
  return value === undefined
    ? undefined
    : readRevisionOption(value, "--expected-revision");
};

/** `<project-id> <name>...` with the change's options. */
export const readKnowledgeChange = (
  parsed: ParsedOptions,
): KnowledgeChangeInput => {
  const [projectId, ...names] = parsed.positionals;
  if (projectId === undefined || names.length === 0)
    throw new CliArgumentError(
      "Give a Project ID and at least one name after it.",
    );
  return {
    commandId: parsed.options.get("--command-id"),
    expectedRevision: optionalRevision(parsed.options),
    names,
    projectId,
  };
};

/** `--project <project-id>` of `maia project knowledge list`. */
export const readKnowledgeList = (
  parsed: ParsedOptions,
): { readonly projectId: string } => {
  requirePositionals(parsed.positionals, 0);
  const projectId = parsed.options.get("--project");
  if (projectId === undefined)
    throw new CliArgumentError("Option '--project' is required.");
  return { projectId };
};
