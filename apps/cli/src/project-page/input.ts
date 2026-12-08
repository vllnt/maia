import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

import { decodeJsonText } from "../command-line/emit/index.js";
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

/**
 * `project page <create|patch|move|archive|restore> --project <project-id> [--file <path>] [--command-id <id>]`:
 * the file, or standard input, holds the operation's parameters without
 * `projectId` and `commandId`, which the CLI adds.
 */
export const readPageWrite = (tokens: readonly string[]) => {
  const { options, positionals } = parseOptions(
    tokens,
    new Set([PROJECT, "--command-id", "--file"]),
  );
  requirePositionals(positionals, 0);
  return {
    commandId: options.get("--command-id"),
    file: options.get("--file"),
    projectId: projectOf(options),
  };
};

const ADDED_KEYS = ["commandId", "projectId"];

const notObject = () =>
  new CliArgumentError(
    "Option '--file' must hold one JSON object: the operation's parameters.",
  );

/** The parameters a write's file holds: one JSON object that leaves the Project and the command ID to the CLI. */
export const readPageWriteParameters = (
  text: string,
): Effect.Effect<Readonly<Record<string, unknown>>, CliArgumentError> =>
  Effect.flatMap(decodeJsonText(text, notObject), (parsed) => {
    if (!Predicate.isObject(parsed) || Array.isArray(parsed))
      return Effect.fail(notObject());
    const added = ADDED_KEYS.filter((key) => Object.hasOwn(parsed, key));
    return added.length === 0
      ? Effect.succeed(Object.fromEntries(Object.entries(parsed)))
      : Effect.fail(
          new CliArgumentError(
            `The file names ${added.join(" and ")}; pass '--project' and '--command-id' instead.`,
          ),
        );
  });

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
