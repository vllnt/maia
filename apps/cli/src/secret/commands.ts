import {
  type SecretSetConfirmParameters,
  secretSetConfirmParametersSchema,
  type SecretSetPreviewResult,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import {
  CliArgumentError,
  type ParsedOptions,
  parseOptions,
  requirePositionals,
} from "../command-line/input/index.js";
import {
  canPrompt,
  readPipedPreview,
  readTwoPhaseMode,
  runTwoPhase,
} from "../command-line/two-phase/index.js";
import { type CliNodeResult, commandIdentifier } from "../local-node/index.js";

import type { SecretCliDependencies } from "./client.js";
import {
  readSecretSet,
  requireValueChannel,
  SET_FLAGS,
  SET_OPTIONS,
  VALUE_STDIN,
} from "./input.js";
import { formatSecretResult, type SecretResult } from "./output/index.js";

/** What the secret leaves need of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: SecretCliDependencies;
};

type CommandEffect = Effect.Effect<
  number,
  CliArgumentError,
  SecureRandom.SecureRandom
>;

/** A value in bytes a stdin read allows: the schema's own limit is lower, and it names the field. */
const VALUE_READ = {
  label: "secret value",
  maxBytes: 16 * 1024,
  maxChunks: 64,
};

const write =
  (context: CommandContext) =>
  (result: CliNodeResult<SecretResult>): number =>
    writeNodeResult(result, context, {
      toResult: (value) => ({ command: value.method, result: value }),
      toText: formatSecretResult,
    });

const unavailable = () => Effect.die(new Error("Missing secret client."));

const MISSING_VALUE =
  "Give the value on standard input with '--value-stdin', or run the command at a terminal.";

/** The value a script pipes in: standard input without its one trailing line break. */
const readValueFromStdin = (
  context: CommandContext,
): Effect.Effect<string, CliArgumentError> => {
  const { stdin } = context.io;
  return stdin === undefined
    ? Effect.fail(new CliArgumentError("Standard input is unavailable."))
    : Effect.map(stdin(VALUE_READ), (text) => text.replace(/\r?\n$/u, ""));
};

/** The value a person types: hidden, so the terminal never echoes it and no scrollback keeps it. */
const readValueAtTerminal = (
  context: CommandContext,
  name: string,
): Effect.Effect<string, CliArgumentError> => {
  const { prompt } = context.io;
  return canPrompt(context) && prompt !== undefined
    ? Effect.map(
        prompt(`Value for ${name} (input is hidden): `, { secret: true }),
        (answer) => answer ?? "",
      )
    : Effect.fail(new CliArgumentError(MISSING_VALUE));
};

/** Takes the value from standard input or the terminal, never from an argument, and refuses an empty one. */
const readSecretValue = (
  context: CommandContext,
  input: ReturnType<typeof readSecretSet>,
): Effect.Effect<string, CliArgumentError> =>
  Effect.flatMap(
    input.valueFromStdin
      ? readValueFromStdin(context)
      : readValueAtTerminal(context, input.name),
    (value) =>
      value === ""
        ? Effect.fail(
            new CliArgumentError("No value was given; nothing changed."),
          )
        : Effect.succeed(value),
  );

const invalidPreview = () =>
  new CliArgumentError(
    "The piped preview is invalid; pipe the output of 'maia --json secret set <name> --dry-run' with the value added as 'secretValue'.",
  );

/** The origin, header, Workspace and Project a preview bound, as the confirmation repeats them. */
const bindingOf = (preview: object) =>
  Object.fromEntries(
    ["header", "origin", "projectId", "workspaceId"].flatMap((key) => {
      const value: unknown = Reflect.get(preview, key);
      return value === undefined ? [] : [[key, value]];
    }),
  );

/**
 * What a confirmation takes: the preview's name, revision, expiry, digest and
 * binding, the command, and the value. The checked parameters name no field the value
 * could appear in beyond `secretValue`, and a failure names none of its input.
 */
const confirmation = (
  preview: object,
  commandId: string,
  secretValue: unknown,
): Effect.Effect<SecretSetConfirmParameters, CliArgumentError> => {
  const parsed = secretSetConfirmParametersSchema.safeParse({
    ...bindingOf(preview),
    commandId,
    expectedRevision: Reflect.get(preview, "expectedRevision"),
    expiresAt: Reflect.get(preview, "expiresAt"),
    inputDigest: Reflect.get(preview, "inputDigest"),
    name: Reflect.get(preview, "name"),
    secretValue,
  });
  return parsed.success
    ? Effect.succeed(parsed.data)
    : Effect.fail(invalidPreview());
};

/** What a person reads before typing the value at a terminal. */
const PROMPT = {
  describe: (preview: SecretSetPreviewResult): string =>
    `${formatSecretResult({ command: preview.method, result: preview })}The value you type next is hidden and goes to this Node's secret store alone.\n`,
  question: "Set the value of this secret?",
};

/**
 * `--confirm-stdin` takes the name, revision, expiry and digest from the
 * piped preview and the value from its `secretValue` field, so it takes no
 * option; the piped preview may name the command to retry.
 */
const confirmFromStdin = (
  parsed: ParsedOptions,
  context: CommandContext,
  confirm: NonNullable<SecretCliDependencies["confirmSecretSet"]>,
): CommandEffect =>
  Effect.gen(function* () {
    requirePositionals(parsed.positionals, 0);
    if (parsed.options.size > 0 || parsed.flags.has(VALUE_STDIN))
      return yield* new CliArgumentError(
        "'--confirm-stdin' takes the name, revision, value and command from the piped preview, and no other option.",
      );
    const piped = yield* readPipedPreview(context);
    const named = Reflect.get(piped, "commandId");
    const commandId = yield* commandIdentifier(
      typeof named === "string" ? named : undefined,
    );
    const parameters = yield* confirmation(
      piped,
      commandId,
      Reflect.get(piped, "secretValue"),
    );
    return write(context)(yield* confirm(parameters));
  });

/** Asks for the value after the preview, once a person or `--yes` confirms. */
const confirmTyped =
  (
    context: CommandContext,
    input: ReturnType<typeof readSecretSet>,
    confirm: NonNullable<SecretCliDependencies["confirmSecretSet"]>,
  ) =>
  (previewed: object) =>
    Effect.gen(function* () {
      const value = yield* readSecretValue(context, input);
      const commandId = yield* commandIdentifier(input.commandId);
      return yield* confirm(yield* confirmation(previewed, commandId, value));
    });

/** The preview names the command, so a retry of a set it confirmed replays instead of refusing the name. */
const previewParameters = (input: ReturnType<typeof readSecretSet>) => ({
  ...input.binding,
  ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
  name: input.name,
});

/**
 * `maia secret set <name>`: the Node previews the name, then a person types
 * the value at a terminal, or `--yes --value-stdin` previews and confirms with
 * the value on standard input, or `--confirm-stdin` confirms a piped preview.
 * The value reaches the Node's secret store and nowhere else: no argument,
 * preview, receipt, event or output carries it.
 */
export const runSecretSet = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, SET_OPTIONS, SET_FLAGS);
    const mode = readTwoPhaseMode(parsed.flags, context);
    const { confirmSecretSet: confirm, previewSecretSet: preview } =
      context.dependencies;
    if (confirm === undefined || preview === undefined)
      return yield* unavailable();
    if (mode === "confirm-stdin")
      return yield* confirmFromStdin(parsed, context, confirm);
    const input = readSecretSet(parsed);
    requireValueChannel(mode, input.valueFromStdin);
    const writeResult = write(context);
    return yield* runTwoPhase({
      confirm: confirmTyped(context, input, confirm),
      context,
      mode,
      preview: () => preview(previewParameters(input)),
      prompt: PROMPT,
      writeConfirm: writeResult,
      writePreview: writeResult,
    });
  });
