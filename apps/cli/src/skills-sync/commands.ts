import {
  MAX_SKILLS_SYNC_NODES,
  type ProtocolError,
  type SkillsSyncPreviewParameters,
  skillsSyncPreviewParametersSchema,
  skillsSyncShowParametersSchema,
} from "@maiaos/sdk";
import {
  confirmSkillsSyncFanOut,
  previewSkillsSyncFanOut,
  showSkillsSyncFanOut,
  type SkillsSyncNode,
} from "@maiaos/sdk/node/effect";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import type { OutputContext } from "../command-line/emit/index.js";
import { reportError, writeSuccess } from "../command-line/emit/index.js";
import {
  CliArgumentError,
  type OptionSpec,
  type ParsedOptions,
  parseOptionsWith,
  readNodeName,
} from "../command-line/input/index.js";
import {
  readTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
  type TwoPhaseMode,
} from "../command-line/two-phase/index.js";
import {
  type CliNodeEffect,
  type CliNodeResult,
  commandIdentifier,
} from "../local-node/index.js";

import type { SkillsSyncCliDependencies } from "./client.js";
import {
  blockerOf,
  type CliSkillsSyncResult,
  formatSkillsSyncResult,
  type SkillsSyncConfirmOutput,
  type SkillsSyncKind,
  type SkillsSyncOutput,
  type SkillsSyncPreviewOutput,
  type SkillsSyncShowOutput,
} from "./output.js";
import { readPipedPreview, requireSameChange } from "./piped-preview.js";
import { readSetFile } from "./set-file.js";

type Dependencies = Partial<SkillsSyncCliDependencies>;

/** What the leaves need of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly bindNode?: (name: string) => Dependencies;
};

type CommandEffect = Effect.Effect<
  number,
  CliArgumentError,
  SecureRandom.SecureRandom
>;

/** The exit code of a fan-out that ran but did not apply everywhere. */
const INCOMPLETE = 1;

/** A Node's answer as the SDK fan-out reads it: its failure is the protocol error the CLI would print. */
const lift = <TValue>(
  effect: CliNodeEffect<TValue>,
): Effect.Effect<TValue, ProtocolError, SecureRandom.SecureRandom> =>
  Effect.flatMap(effect, (result) =>
    result.ok ? Effect.succeed(result.value) : Effect.fail(result.error),
  );

type SyncNode = SkillsSyncNode<ProtocolError, SecureRandom.SecureRandom>;

const syncNodeOf = (
  name: string,
  dependencies: Dependencies,
): Effect.Effect<SyncNode, CliArgumentError> => {
  const { confirmSkillsSync, previewSkillsSync, showSkillsSync } = dependencies;
  if (
    confirmSkillsSync === undefined ||
    previewSkillsSync === undefined ||
    showSkillsSync === undefined
  )
    return Effect.fail(new CliArgumentError("Skills sync is unavailable."));
  return Effect.succeed({
    confirm: (parameters) => lift(confirmSkillsSync(parameters)),
    node: name,
    preview: (parameters) => lift(previewSkillsSync(parameters)),
    show: (parameters) => lift(showSkillsSync(parameters)),
  });
};

/** Each named Node, bound as the Node the CLI reaches under that name. */
const syncNodesOf = (
  context: CommandContext,
  names: readonly string[],
): Effect.Effect<readonly SyncNode[], CliArgumentError> => {
  const { bindNode } = context;
  if (bindNode === undefined)
    return Effect.fail(new CliArgumentError("This CLI cannot reach Nodes."));
  return Effect.forEach(names, (name) => syncNodeOf(name, bindNode(name)));
};

/** The SDK refuses a fan-out that names no exact Node set; to the person that is a usage error. */
const usageError = (error: { readonly message: string }): CliArgumentError =>
  new CliArgumentError(error.message);

/** The Nodes a leaf names: one to the SDK's bound, each an exact Node name. */
const readNodeNames = (positionals: readonly string[]): readonly string[] => {
  if (positionals.length === 0 || positionals.length > MAX_SKILLS_SYNC_NODES)
    throw new CliArgumentError(
      `Name one to ${String(MAX_SKILLS_SYNC_NODES)} Nodes.`,
    );
  return positionals.map(readNodeName);
};

const readWorkspace = (parsed: ParsedOptions): string => {
  const workspace = parsed.options.get("--workspace");
  if (workspace === undefined)
    throw new CliArgumentError("Option '--workspace' is required.");
  return workspace;
};

const write =
  (context: CommandContext, setFile?: string) =>
  (output: SkillsSyncOutput): number => {
    const error = blockerOf(output);
    writeSuccess<CliSkillsSyncResult>(
      { command: output.method, result: output },
      error === undefined ? context : { ...context, error, ok: false },
      (result) => formatSkillsSyncResult(result, setFile),
    );
    return error === undefined ? 0 : INCOMPLETE;
  };

const writeResult =
  <TOutput extends SkillsSyncOutput>(
    context: CommandContext,
    setFile?: string,
  ) =>
  (result: CliNodeResult<TOutput>): number =>
    result.ok
      ? write(context, setFile)(result.value)
      : reportError(result.error, context);

const ok = <TValue>(value: TValue): CliNodeResult<TValue> => ({
  ok: true,
  value,
});

const SHOW_OPTIONS = new Set(["--workspace"]);

/** `maia skills sync show <node>... --workspace <workspace-key>`. */
export const runSkillsSyncShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptionsWith(tokens, {
      allowed: SHOW_OPTIONS,
      allowedFlags: new Set(),
      repeatable: new Set(),
    });
    const names = readNodeNames(parsed.positionals);
    const parameters = skillsSyncShowParametersSchema.safeParse({
      workspace: readWorkspace(parsed),
    });
    if (!parameters.success)
      return yield* new CliArgumentError("The Workspace key is invalid.");
    const nodes = yield* syncNodesOf(context, names);
    const shown = yield* Effect.mapError(
      showSkillsSyncFanOut(nodes, parameters.data),
      usageError,
    );
    const output: SkillsSyncShowOutput = {
      method: "skills.sync.show",
      nodes: shown,
      workspace: parameters.data.workspace,
    };
    return write(context)(output);
  });

const PREVIEW_BAD_INPUT =
  "The set, the Workspace key or the command ID is invalid; a set file holds { digest, skills, source }.";

/** What a leaf asks of every Node, checked once before a Node answers. */
const readParameters = (input: unknown): SkillsSyncPreviewParameters => {
  const parsed = skillsSyncPreviewParametersSchema.safeParse(input);
  if (!parsed.success) throw new CliArgumentError(PREVIEW_BAD_INPUT);
  return parsed.data;
};

const changeOf = (kind: SkillsSyncKind, set: unknown) =>
  kind === "apply" ? { kind, set } : { kind };

const syncOptions = (kind: SkillsSyncKind): OptionSpec => ({
  allowed: new Set([
    "--command-id",
    "--workspace",
    ...(kind === "apply" ? ["--set"] : []),
  ]),
  allowedFlags: new Set(TWO_PHASE_FLAGS),
  repeatable: new Set(),
});

/** The Nodes and Workspace of a preview; a piped confirmation takes them from the piped preview. */
const readTarget = (
  parsed: ParsedOptions,
  mode: TwoPhaseMode,
): { readonly names: readonly string[]; readonly workspace: string } => {
  if (mode !== "confirm-stdin")
    return {
      names: readNodeNames(parsed.positionals),
      workspace: readWorkspace(parsed),
    };
  if (
    parsed.positionals.length > 0 ||
    parsed.options.has("--workspace") ||
    parsed.options.has("--command-id")
  )
    throw new CliArgumentError(
      "The Nodes, '--workspace' and '--command-id' belong to the preview; '--confirm-stdin' takes the piped preview.",
    );
  return { names: [], workspace: "" };
};

const PROMPTS = {
  apply: "Apply this set on every Node listed?",
  rollback: "Roll every Node listed back to its previous set?",
} as const;

type Run = {
  readonly context: CommandContext;
  readonly kind: SkillsSyncKind;
  readonly parsed: ParsedOptions;
  readonly set: unknown;
};

type Step<TOutput> = Effect.Effect<
  CliNodeResult<TOutput>,
  CliArgumentError,
  SecureRandom.SecureRandom
>;

/** The preview step: one preview per named Node, each on its own state. */
const previewStep =
  ({ context, kind, parsed, set }: Run, names: readonly string[]) =>
  (): Step<SkillsSyncPreviewOutput> =>
    Effect.gen(function* () {
      const commandId = yield* commandIdentifier(
        parsed.options.get("--command-id"),
      );
      const workspace = readWorkspace(parsed);
      const parameters = readParameters({
        change: changeOf(kind, set),
        commandId,
        workspace,
      });
      const nodes = yield* syncNodesOf(context, names);
      const fanOut = yield* Effect.mapError(
        previewSkillsSyncFanOut(nodes, parameters),
        usageError,
      );
      return ok({
        ...fanOut,
        commandId,
        kind,
        method: "skills.sync.preview",
        workspace,
      });
    });

const confirmFanOut = (
  { context, kind, set }: Run,
  piped: object,
): Step<SkillsSyncConfirmOutput> =>
  Effect.gen(function* () {
    const preview = readPipedPreview(piped);
    const { commandId, workspace } = preview;
    const { change } = readParameters({
      change: changeOf(kind, set),
      commandId,
      workspace,
    });
    requireSameChange(preview, { change, commandId, workspace });
    const nodes = yield* syncNodesOf(
      context,
      preview.nodes.map(({ node }) => node),
    );
    const fanOut = yield* Effect.mapError(
      confirmSkillsSyncFanOut(nodes, { change, preview }),
      usageError,
    );
    return ok({
      ...fanOut,
      commandId,
      kind,
      method: "skills.sync.confirm",
      workspace,
    });
  });

/** The confirm step: each ready Node gets the proof it gave, or no Node gets anything. */
const confirmStep = (run: Run) => (piped: object) => confirmFanOut(run, piped);

const runSync =
  (kind: SkillsSyncKind) =>
  (tokens: readonly string[], context: CommandContext): CommandEffect =>
    Effect.gen(function* () {
      const parsed = parseOptionsWith(tokens, syncOptions(kind));
      const mode = readTwoPhaseMode(parsed.flags, context);
      const { names } = readTarget(parsed, mode);
      const setFile = parsed.options.get("--set");
      if (kind === "apply" && setFile === undefined)
        throw new CliArgumentError("Option '--set' is required.");
      const set =
        setFile === undefined ? undefined : yield* readSetFile(setFile);
      const run: Run = { context, kind, parsed, set };
      return yield* runTwoPhase({
        confirm: confirmStep(run),
        context,
        mode,
        preview: previewStep(run, names),
        prompt: {
          describe: (preview) =>
            formatSkillsSyncResult(
              { command: preview.method, result: preview },
              setFile,
            ),
          question: PROMPTS[kind],
        },
        writeConfirm: writeResult(context, setFile),
        writePreview: writeResult(context, setFile),
      });
    });

/** `maia skills sync apply <node>... --workspace <workspace-key> --set <file>`: preview on every Node, a person confirms, each Node applies and writes its receipt. */
export const runSkillsSyncApply = runSync("apply");

/** `maia skills sync rollback <node>... --workspace <workspace-key>`: every Node returns to the set it pinned before its current one. */
export const runSkillsSyncRollback = runSync("rollback");
