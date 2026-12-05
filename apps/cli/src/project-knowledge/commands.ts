import {
  projectKnowledgeAddConfirmParametersSchema,
  type ProjectKnowledgeAddPreviewResult,
  projectKnowledgeRemoveConfirmParametersSchema,
  type ProjectKnowledgeRemovePreviewResult,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import { CliArgumentError, parseOptions } from "../command-line/input/index.js";
import {
  confirmParameters,
  readTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
} from "../command-line/two-phase/index.js";
import { type CliNodeResult, commandIdentifier } from "../local-node/index.js";

import { requireSameAdd, requireSameRemoval, revisionOf } from "./change.js";
import type { ProjectKnowledgeCliDependencies } from "./client.js";
import {
  KNOWLEDGE_CHANGE_OPTIONS,
  type KnowledgeChangeInput,
  readKnowledgeChange,
  readKnowledgeList,
} from "./input.js";
import {
  formatProjectKnowledgeResult,
  type ProjectKnowledgeResult,
} from "./output/index.js";
import { manifestOf, readKnowledgeSources } from "./sources.js";
import { uploadKnowledge } from "./upload.js";

/** What the knowledge leaves need of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: Partial<ProjectKnowledgeCliDependencies>;
};

type CommandEffect = Effect.Effect<
  number,
  CliArgumentError,
  SecureRandom.SecureRandom
>;

const write =
  (context: CommandContext) =>
  (result: CliNodeResult<ProjectKnowledgeResult>): number =>
    writeNodeResult(result, context, {
      toResult: (value) => ({ command: value.method, result: value }),
      toText: formatProjectKnowledgeResult,
    });

const requireClient = (
  context: CommandContext,
): Effect.Effect<ProjectKnowledgeCliDependencies, CliArgumentError> => {
  const {
    commitProjectKnowledgeAdd,
    confirmProjectKnowledgeAdd,
    confirmProjectKnowledgeRemove,
    listProjectKnowledge,
    previewProjectKnowledgeAdd,
    previewProjectKnowledgeRemove,
    sendProjectKnowledgeChunk,
  } = context.dependencies;
  return commitProjectKnowledgeAdd === undefined ||
    confirmProjectKnowledgeAdd === undefined ||
    confirmProjectKnowledgeRemove === undefined ||
    listProjectKnowledge === undefined ||
    previewProjectKnowledgeAdd === undefined ||
    previewProjectKnowledgeRemove === undefined ||
    sendProjectKnowledgeChunk === undefined
    ? Effect.fail(new CliArgumentError("Project knowledge is unavailable."))
    : Effect.succeed({
        commitProjectKnowledgeAdd,
        confirmProjectKnowledgeAdd,
        confirmProjectKnowledgeRemove,
        listProjectKnowledge,
        previewProjectKnowledgeAdd,
        previewProjectKnowledgeRemove,
        sendProjectKnowledgeChunk,
      });
};

/** `maia project knowledge list <project-id>`: a Project's files and whether they ride in every turn. */
export const runProjectKnowledgeList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = readKnowledgeList(
      parseOptions(tokens, new Set(["--project"])),
    );
    const client = yield* requireClient(context);
    return write(context)(yield* client.listProjectKnowledge(input));
  });

/** What a person reads before confirming an add at a terminal. */
const ADD_PROMPT = {
  describe: (preview: ProjectKnowledgeAddPreviewResult): string =>
    formatProjectKnowledgeResult({ command: preview.method, result: preview }),
  question: "Add these files?",
};

const REMOVE_PROMPT = {
  describe: (preview: ProjectKnowledgeRemovePreviewResult): string =>
    formatProjectKnowledgeResult({ command: preview.method, result: preview }),
  question: "Remove these files?",
};

/** The preview-side fields a confirmation drops. */
const ADD_PREVIEW_ONLY = ["fileCount", "replaced", "totalBytes"] as const;
const REMOVE_PREVIEW_ONLY = ["fileCount", "totalBytes"] as const;

/**
 * `maia project knowledge add <project-id> <path>...`: the Node previews the
 * files by path, size and digest, then a person confirms, or `--confirm-stdin`
 * confirms a piped preview of the same files. The command sends the bytes in
 * chunks and commits them; the files appear when the commit lands.
 */
export const runProjectKnowledgeAdd = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(
      tokens,
      KNOWLEDGE_CHANGE_OPTIONS,
      new Set(TWO_PHASE_FLAGS),
    );
    const mode = readTwoPhaseMode(parsed.flags, context);
    const input = readKnowledgeChange(parsed);
    const client = yield* requireClient(context);
    const sources = yield* readKnowledgeSources(input.names);
    return yield* runTwoPhase({
      confirm: (preview) => confirmAdd(client, { input, preview, sources }),
      context,
      mode,
      preview: () => previewAdd(client, input, sources),
      prompt: ADD_PROMPT,
      writeConfirm: write(context),
      writePreview: write(context),
    });
  });

const previewAdd = (
  client: ProjectKnowledgeCliDependencies,
  input: KnowledgeChangeInput,
  sources: Parameters<typeof manifestOf>[0],
) =>
  Effect.flatMap(revisionOf(client, input), (revision) =>
    revision.ok
      ? Effect.flatMap(commandIdentifier(input.commandId), (commandId) =>
          client.previewProjectKnowledgeAdd({
            commandId,
            expectedRevision: revision.value,
            files: manifestOf(sources),
            projectId: input.projectId,
          }),
        )
      : Effect.succeed(revision),
  );

const confirmAdd = (
  client: ProjectKnowledgeCliDependencies,
  change: {
    readonly input: KnowledgeChangeInput;
    readonly preview: object;
    readonly sources: Parameters<typeof manifestOf>[0];
  },
) =>
  Effect.flatMap(
    Effect.flatMap(
      confirmParameters(
        projectKnowledgeAddConfirmParametersSchema,
        change.preview,
        ADD_PREVIEW_ONLY,
      ),
      (confirmation) =>
        requireSameAdd(confirmation, change.input, change.sources),
    ),
    (confirmation) => uploadKnowledge(client, confirmation, change.sources),
  );

const previewRemove = (
  client: ProjectKnowledgeCliDependencies,
  input: KnowledgeChangeInput,
) =>
  Effect.flatMap(revisionOf(client, input), (revision) =>
    revision.ok
      ? Effect.flatMap(commandIdentifier(input.commandId), (commandId) =>
          client.previewProjectKnowledgeRemove({
            commandId,
            expectedRevision: revision.value,
            paths: input.names,
            projectId: input.projectId,
          }),
        )
      : Effect.succeed(revision),
  );

const confirmRemove = (
  client: ProjectKnowledgeCliDependencies,
  change: { readonly input: KnowledgeChangeInput; readonly preview: object },
) =>
  Effect.flatMap(
    Effect.flatMap(
      confirmParameters(
        projectKnowledgeRemoveConfirmParametersSchema,
        change.preview,
        REMOVE_PREVIEW_ONLY,
      ),
      (confirmation) => requireSameRemoval(confirmation, change.input),
    ),
    (confirmation) => client.confirmProjectKnowledgeRemove(confirmation),
  );

/**
 * `maia project knowledge rm <project-id> <path>...`: the Node previews the
 * stored paths a removal would delete, then a person confirms, or
 * `--confirm-stdin` confirms a piped preview of the same paths.
 */
export const runProjectKnowledgeRemove = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(
      tokens,
      KNOWLEDGE_CHANGE_OPTIONS,
      new Set(TWO_PHASE_FLAGS),
    );
    const mode = readTwoPhaseMode(parsed.flags, context);
    const input = readKnowledgeChange(parsed);
    const client = yield* requireClient(context);
    return yield* runTwoPhase({
      confirm: (preview) => confirmRemove(client, { input, preview }),
      context,
      mode,
      preview: () => previewRemove(client, input),
      prompt: REMOVE_PROMPT,
      writeConfirm: write(context),
      writePreview: write(context),
    });
  });
