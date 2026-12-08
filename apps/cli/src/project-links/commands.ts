import {
  type ProjectLinkChange,
  projectLinksChangeConfirmParametersSchema,
  type ProjectLinksChangePreviewParameters,
  type ProjectLinksChangePreviewResult,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import {
  CliArgumentError,
  type OptionSpec,
  type ParsedOptions,
  parseOptionsWith,
  requirePositionals,
} from "../command-line/input/index.js";
import {
  confirmParameters,
  readTwoPhaseMode,
  runTwoPhase,
} from "../command-line/two-phase/index.js";
import type { CliNodeResult } from "../local-node/index.js";

import type { ProjectLinksCliDependencies } from "./client.js";
import {
  PROJECT_LINK_OPTIONS,
  readLinkChange,
  readScope,
  readUnlinkChange,
} from "./input.js";
import { formatProjectLinksResult, type ProjectLinksResult } from "./output.js";

/** What the link leaves need of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: Partial<ProjectLinksCliDependencies>;
};

type CommandEffect = Effect.Effect<
  number,
  CliArgumentError,
  SecureRandom.SecureRandom
>;

const write =
  (context: CommandContext) =>
  (result: CliNodeResult<ProjectLinksResult>): number =>
    writeNodeResult(result, context, {
      toResult: (value) => ({ command: value.method, result: value }),
      toText: formatProjectLinksResult,
    });

/** `maia project links list --project <project-id> --container <container-id>`. */
export const runProjectLinks = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { listProjectLinks } = context.dependencies;
    if (listProjectLinks === undefined)
      return yield* new CliArgumentError("Project links are unavailable.");
    const parsed = parseOptionsWith(tokens, PROJECT_LINK_OPTIONS.list);
    requirePositionals(parsed.positionals, 0);
    return write(context)(yield* listProjectLinks(readScope(parsed)));
  });

/** What a person reads before confirming a change at a terminal. */
const describe = (preview: ProjectLinksChangePreviewResult): string =>
  formatProjectLinksResult({ command: preview.method, result: preview });

type ChangeSpec = {
  readonly kind: ProjectLinkChange["kind"];
  readonly options: OptionSpec;
  readonly question: string;
  readonly read: (
    parsed: ParsedOptions,
  ) => Effect.Effect<
    ProjectLinksChangePreviewParameters,
    CliArgumentError,
    SecureRandom.SecureRandom
  >;
};

type ConfirmChange = NonNullable<
  CommandContext["dependencies"]["confirmProjectLinkChange"]
>;

/** A preview confirms through the leaf of its own action: `unlink` cannot confirm a link. */
const confirmOwnKind =
  (kind: ProjectLinkChange["kind"], confirm: ConfirmChange) =>
  (preview: object) =>
    Effect.flatMap(
      confirmParameters(projectLinksChangeConfirmParametersSchema, preview, [
        "current",
      ]),
      (parameters) =>
        parameters.change.kind === kind
          ? confirm(parameters)
          : Effect.fail(
              new CliArgumentError(
                `The piped preview is a ${parameters.change.kind} change; confirm it with 'maia project ${parameters.change.kind} --confirm-stdin'.`,
              ),
            ),
    );

const runChange = (
  tokens: readonly string[],
  context: CommandContext,
  spec: ChangeSpec,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptionsWith(tokens, spec.options);
    const mode = readTwoPhaseMode(parsed.flags, context);
    if (mode === "confirm-stdin") requirePositionals(parsed.positionals, 0);
    const { confirmProjectLinkChange, previewProjectLinkChange } =
      context.dependencies;
    if (
      confirmProjectLinkChange === undefined ||
      previewProjectLinkChange === undefined
    )
      return yield* new CliArgumentError(
        "Project link changes are unavailable.",
      );
    return yield* runTwoPhase({
      confirm: confirmOwnKind(spec.kind, confirmProjectLinkChange),
      context,
      mode,
      preview: () =>
        Effect.flatMap(spec.read(parsed), previewProjectLinkChange),
      prompt: { describe, question: spec.question },
      writeConfirm: write(context),
      writePreview: write(context),
    });
  });

/** `maia project link --project <id> --container <id> (--repo <host>/<owner>/<name> | --folder <path> [--label <text>])`. */
export const runProjectLink = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runChange(tokens, context, {
    kind: "link",
    options: PROJECT_LINK_OPTIONS.link,
    question: "Link this to the Project on this Node?",
    read: readLinkChange,
  });

/** `maia project unlink --project <id> --container <id> <link-id> --expected-revision <revision>`. */
export const runProjectUnlink = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  runChange(tokens, context, {
    kind: "unlink",
    options: PROJECT_LINK_OPTIONS.unlink,
    question: "Unlink this from the Project? Its record stays as evidence.",
    read: readUnlinkChange,
  });
