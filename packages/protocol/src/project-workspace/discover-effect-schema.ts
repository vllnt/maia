import * as Schema from "effect/Schema";

import { recordedAtEffectSchema } from "../envelope/effect-schema.js";
import { hasControlCharacter } from "../envelope/index.js";

import {
  MAX_PROJECT_DISCOVER_REPOSITORIES,
  MAX_PROJECT_DISCOVER_ROOTS,
} from "./policy.js";

const utf8 = new TextEncoder();

const boundedText = (maximumBytes: number, expected: string) =>
  Schema.String.check(
    Schema.makeFilter(
      (value) =>
        value.length > 0 &&
        utf8.encode(value).byteLength <= maximumBytes &&
        !hasControlCharacter(value),
      { expected },
    ),
  );

/** An absolute path on the Node's machine. */
const absolutePathEffectSchema = Schema.String.check(
  Schema.isBetweenLength(2, 4096),
  Schema.isPattern(/^\/[^\0]*$/u),
);

/**
 * Where to look besides the Node's default code folders: absolute folders
 * under the home folder of the Node's user. The Node refuses one outside it.
 */
export const projectDiscoverParametersEffectSchema = Schema.Struct({
  roots: Schema.optional(
    Schema.Array(absolutePathEffectSchema).check(
      Schema.isMaxLength(MAX_PROJECT_DISCOVER_ROOTS),
    ),
  ),
});

/**
 * One Git repository the Node found that is no Project yet. `branch` is the
 * default branch of its `origin` remote as last fetched, else the branch it
 * has checked out; `lastActivityAt` is when its `HEAD` last moved. `remote`
 * is the host and repository path of `origin`, never a user name, password
 * or token. Each field comes from the repository's `.git` folder alone.
 */
export const discoveredRepositoryEffectSchema = Schema.Struct({
  branch: Schema.optional(boundedText(1024, "a branch name")),
  lastActivityAt: Schema.optional(recordedAtEffectSchema),
  name: boundedText(255, "a folder name"),
  path: absolutePathEffectSchema,
  remote: Schema.optional(
    Schema.Struct({
      host: boundedText(255, "a host name"),
      repository: boundedText(1024, "a repository path"),
    }),
  ),
});

/**
 * One folder the Node looked in: `scanned` whole, `partial` when a bound
 * stopped it, `missing` when it does not exist, `refused` when it lies
 * outside the home folder, is a link or is no folder.
 */
export const projectDiscoverRootEffectSchema = Schema.Struct({
  path: absolutePathEffectSchema,
  state: Schema.Literals(["scanned", "partial", "missing", "refused"]),
});

/**
 * The Git repositories under the roots that are no Project yet, the
 * latest activity first. `limited` says a bound (time, folders or count)
 * stopped the scan, so a second look may find more.
 */
export const projectDiscoverResultEffectSchema = Schema.Struct({
  elapsedMilliseconds: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  limited: Schema.Boolean,
  method: Schema.Literal("project.discover"),
  repositories: Schema.Array(discoveredRepositoryEffectSchema).check(
    Schema.isMaxLength(MAX_PROJECT_DISCOVER_REPOSITORIES),
  ),
  roots: Schema.Array(projectDiscoverRootEffectSchema).check(
    Schema.isMaxLength(MAX_PROJECT_DISCOVER_ROOTS * 2),
  ),
});

export const projectDiscoverRequestPayloadEffectSchemas = [
  Schema.Struct({
    method: Schema.Literal("project.discover"),
    parameters: projectDiscoverParametersEffectSchema,
  }),
] as const;

export const projectDiscoverSuccessResultEffectSchemas = [
  projectDiscoverResultEffectSchema,
] as const;
