import {
  CliArgumentError,
  parseOptions,
  readPageSize,
  readRevisionOption,
  requirePositionals,
} from "../command-line/input/index.js";

const PROJECT = "--project";
const PAGE = "--page";
/** The most entries one `project.page.history` read returns. */
const MAX_HISTORY_PAGE = 50;

const projectOf = (options: ReadonlyMap<string, string>): string => {
  const projectId = options.get(PROJECT);
  if (projectId === undefined)
    throw new CliArgumentError(`Option '${PROJECT}' is required.`);
  return projectId;
};

/** `project page list --project <project-id> [--state <active|all>]`: `all` lists the archived pages after the active ones. */
export const readPageList = (tokens: readonly string[]) => {
  const { options, positionals } = parseOptions(
    tokens,
    new Set([PROJECT, "--state"]),
  );
  requirePositionals(positionals, 0);
  const state = options.get("--state") ?? "active";
  if (state !== "active" && state !== "all")
    throw new CliArgumentError("Option '--state' must be active or all.");
  return {
    projectId: projectOf(options),
    ...(state === "all" ? { includeArchived: true } : {}),
  };
};

/**
 * `project page show --project <project-id> [--page <page-id> | --slug <slug>]`:
 * the Home when neither names a page.
 */
export const readPageShow = (tokens: readonly string[]) => {
  const { options, positionals } = parseOptions(
    tokens,
    new Set([PAGE, PROJECT, "--slug"]),
  );
  requirePositionals(positionals, 0);
  const pageId = options.get(PAGE);
  const slug = options.get("--slug");
  if (pageId !== undefined && slug !== undefined)
    throw new CliArgumentError(
      `Options '${PAGE}' and '--slug' each name a page: pass one.`,
    );
  const projectId = projectOf(options);
  return pageId === undefined
    ? { projectId, slug: slug ?? "home" }
    : { pageId, projectId };
};

/**
 * `project page history read --project <project-id> [--page <page-id>] [--before <revision>] [--limit <1..50>]`:
 * the Home's history when the command names no page, since the Home's id is its
 * Project's.
 */
export const readPageHistory = (tokens: readonly string[]) => {
  const { options, positionals } = parseOptions(
    tokens,
    new Set([PAGE, PROJECT, "--before", "--limit"]),
  );
  requirePositionals(positionals, 0);
  const projectId = projectOf(options);
  const before = options.get("--before");
  return {
    limit: readPageSize(options.get("--limit"), MAX_HISTORY_PAGE),
    pageId: options.get(PAGE) ?? projectId,
    projectId,
    ...(before === undefined
      ? {}
      : { beforeRevision: readRevisionOption(before, "--before") }),
  };
};
