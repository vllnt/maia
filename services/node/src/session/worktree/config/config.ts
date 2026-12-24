import { join } from "node:path";

import { Effect, Option, Schema } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import { pathKind, readRegularFile } from "../files/index.js";

import { sessionWorktreePolicy } from "./policy.js";

/**
 * What a Project asks of each coding Session worktree, from
 * `.maia/worktree.json` in its canonical checkout: the git-ignored files to
 * copy in (such as `.env`), one setup command run before the first launch,
 * one teardown command run right before the Node removes the worktree, one
 * dev command that serves the Project for a Session's browser preview, and
 * whether its workers get the `maia-worker` Skill (`workerSkills`, default
 * true). A teardown or a dev command comes with a setup: one confirmation
 * covers them all.
 */
export type SessionWorktreeConfig = {
  readonly copy: readonly string[];
  readonly dev?: readonly string[];
  readonly setup?: readonly string[];
  readonly teardown?: readonly string[];
  readonly workerSkills: boolean;
};

const utf8Bytes = (value: string): number => Buffer.byteLength(value, "utf8");

/**
 * A worktree-relative path that cannot name its parent, the user's home, Git
 * metadata or an absolute location.
 */
export const isSafeRelativePath = (value: string): boolean =>
  value.length > 0 &&
  utf8Bytes(value) <= sessionWorktreePolicy.maximumCopyPathBytes &&
  !value.includes("\0") &&
  !value.includes("\\") &&
  !value.startsWith("/") &&
  !value.startsWith("~") &&
  value
    .split("/")
    .every(
      (segment) =>
        segment !== "" &&
        segment !== "." &&
        segment !== ".." &&
        segment !== ".git",
    );

const relativePathSchema = Schema.String.check(
  Schema.makeFilter(isSafeRelativePath, {
    expected:
      "a relative path inside the worktree without '..', '.git' or an absolute start",
  }),
);

const setupArgumentSchema = Schema.String.check(
  Schema.makeFilter(
    (value) =>
      value.length > 0 &&
      !value.includes("\0") &&
      utf8Bytes(value) <= sessionWorktreePolicy.maximumSetupArgumentBytes,
    { expected: "a non-empty setup argument of up to 1024 bytes" },
  ),
);

const commandSchema = Schema.Array(setupArgumentSchema).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(sessionWorktreePolicy.maximumSetupArguments),
);

const configSchema = Schema.Struct({
  copy: Schema.optional(
    Schema.Array(relativePathSchema).check(
      Schema.isMaxLength(sessionWorktreePolicy.maximumCopies),
      Schema.makeFilter((paths) => new Set(paths).size === paths.length, {
        expected: "distinct copy paths",
      }),
    ),
  ),
  dev: Schema.optional(commandSchema),
  schemaVersion: Schema.Literal(1),
  setup: Schema.optional(commandSchema),
  teardown: Schema.optional(commandSchema),
  workerSkills: Schema.optional(Schema.Boolean),
}).check(
  Schema.makeFilter(
    (config) =>
      config.setup !== undefined ||
      (config.teardown === undefined && config.dev === undefined),
    { expected: "a 'teardown' or 'dev' command beside a 'setup' command" },
  ),
);
const decodeConfig = Schema.decodeUnknownEffect(
  Schema.fromJsonString(configSchema),
  { onExcessProperty: "error" },
);

const invalidConfig = (detail: string): NodeRuntimeError =>
  makeNodeRuntimeError(
    "configuration_invalid",
    `The Project's ${sessionWorktreePolicy.configPath} is invalid: ${detail}`,
  );

/** Parses the Project's worktree configuration text. */
export const parseSessionWorktreeConfig = (
  text: string,
): Effect.Effect<SessionWorktreeConfig, NodeRuntimeError> =>
  decodeConfig(text).pipe(
    Effect.map((decoded) => ({
      copy: decoded.copy ?? [],
      ...(decoded.dev === undefined ? {} : { dev: decoded.dev }),
      ...(decoded.setup === undefined ? {} : { setup: decoded.setup }),
      ...(decoded.teardown === undefined ? {} : { teardown: decoded.teardown }),
      workerSkills: decoded.workerSkills ?? true,
    })),
    Effect.mapError(() =>
      invalidConfig(
        "expected schemaVersion 1, an optional 'copy' list of distinct relative paths, an optional 'setup' command array, optional 'teardown' and 'dev' command arrays beside a 'setup', and an optional 'workerSkills' boolean.",
      ),
    ),
  );

const noConfig: SessionWorktreeConfig = { copy: [], workerSkills: true };

/**
 * Reads the Project's worktree configuration from its canonical checkout,
 * never through a symlink; no file means nothing to copy or set up.
 */
export const readSessionWorktreeConfig = Effect.fn(
  "SessionWorktree.readConfig",
)(function* (canonicalRoot: string) {
  const directory = join(canonicalRoot, ".maia");
  const kind = yield* pathKind(directory);
  if (kind === "missing") return noConfig;
  if (kind !== "directory")
    return yield* Effect.fail(invalidConfig(".maia is not a directory."));
  const bytes = yield* readRegularFile(
    join(directory, "worktree.json"),
    sessionWorktreePolicy.maximumConfigBytes,
  ).pipe(
    Effect.mapError(() =>
      invalidConfig("it must be a regular file of up to 16 KiB, not a link."),
    ),
  );
  if (Option.isNone(bytes)) return noConfig;
  const text = yield* Effect.try({
    catch: () => invalidConfig("it is not UTF-8 text."),
    try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes.value),
  });
  return yield* parseSessionWorktreeConfig(text);
});
