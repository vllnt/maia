import {
  type ProjectLinkChange,
  projectLinksListParametersSchema,
  projectLinkTargetSchema,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type OptionSpec,
  type ParsedOptions,
  readExpectedRevision,
  requirePositionals,
} from "../command-line/input/index.js";
import { TWO_PHASE_FLAGS } from "../command-line/two-phase/index.js";
import { commandIdentifier } from "../local-node/index.js";

const SCOPE = ["--container", "--project"] as const;

/** The options each leaf takes. */
export const PROJECT_LINK_OPTIONS = {
  link: {
    allowed: new Set([
      ...SCOPE,
      "--command-id",
      "--folder",
      "--label",
      "--repo",
    ]),
    allowedFlags: new Set(TWO_PHASE_FLAGS),
    repeatable: new Set<string>(),
  },
  list: {
    allowed: new Set(SCOPE),
    allowedFlags: new Set<string>(),
    repeatable: new Set<string>(),
  },
  unlink: {
    allowed: new Set([...SCOPE, "--command-id", "--expected-revision"]),
    allowedFlags: new Set(TWO_PHASE_FLAGS),
    repeatable: new Set<string>(),
  },
} satisfies Record<string, OptionSpec>;

/** `--project <project-id> --container <container-id>`, both exact. */
export const readScope = (parsed: ParsedOptions) => {
  const scope = projectLinksListParametersSchema.safeParse({
    containerId: parsed.options.get("--container"),
    projectId: parsed.options.get("--project"),
  });
  if (!scope.success)
    throw new CliArgumentError(
      "Give '--project <project-id>' and '--container <container-id>', the exact IDs 'maia project list' and 'maia container list' print.",
    );
  return scope.data;
};

/** `<host>/<owner>/<name>`, such as `github.com/example-org/app`. */
const repoTarget = (value: string) => {
  const slash = value.indexOf("/");
  return {
    host: slash < 0 ? value : value.slice(0, slash),
    kind: "repo",
    repository: slash < 0 ? "" : value.slice(slash + 1),
  };
};

const targetOf = (parsed: ParsedOptions) => {
  const folder = parsed.options.get("--folder");
  const repo = parsed.options.get("--repo");
  const label = parsed.options.get("--label");
  if ((folder === undefined) === (repo === undefined))
    throw new CliArgumentError("Give exactly one of '--repo' or '--folder'.");
  if (repo !== undefined && label !== undefined)
    throw new CliArgumentError("Option '--label' goes with '--folder'.");
  const target = projectLinkTargetSchema.safeParse(
    repo === undefined
      ? {
          kind: "folder",
          path: folder,
          ...(label === undefined ? {} : { label }),
        }
      : repoTarget(repo),
  );
  if (!target.success)
    throw new CliArgumentError(
      "The link target is invalid: '--repo' takes <host>/<owner>/<name> with a lower-case host; '--folder' takes an absolute path in normal form, other than '/'.",
    );
  return target.data;
};

const withScope = (parsed: ParsedOptions, change: ProjectLinkChange) =>
  Effect.map(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) => ({ ...readScope(parsed), change, commandId }),
  );

/** `link --project <id> --container <id> (--repo <host>/<owner>/<name> | --folder <path> [--label <text>])`. */
export const readLinkChange = (parsed: ParsedOptions) => {
  requirePositionals(parsed.positionals, 0);
  return withScope(parsed, { kind: "link", target: targetOf(parsed) });
};

/** `unlink --project <id> --container <id> <link-id> --expected-revision <revision>`. */
export const readUnlinkChange = (parsed: ParsedOptions) => {
  requirePositionals(parsed.positionals, 1);
  return withScope(parsed, {
    expectedRevision: readExpectedRevision(
      parsed.options.get("--expected-revision"),
    ),
    kind: "unlink",
    linkId: parsed.positionals[0] ?? "",
  });
};
