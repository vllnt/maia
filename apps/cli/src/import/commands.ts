import {
  ADOPTION_REFUSED_ERROR_CODE,
  type ProtocolError,
  type SessionAdoptAlreadyAdopted,
  type SessionAdoptConfirmParameters,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  LABEL_OPTION,
  type ParsedOptions,
  parseOptions,
  parseOptionsWith,
  readTwoPhaseMode,
  reportError,
  requireOneLabelPerOption,
  requirePositionals,
  runTwoPhase,
  TWO_PHASE_FLAGS,
  writeSuccess,
} from "../command-line/index.js";
import type { CliNodeResult } from "../local-node/index.js";

import {
  confirmImport,
  firstFailure,
  type ImportPlan,
  type ImportResult,
  parseManifest,
  previewImport,
  readImportPlan,
  readManifestFile,
} from "./batch/index.js";
import {
  readAdopt,
  readAttach,
  readHistory,
  readHistorySearch,
  readScan,
} from "./input.js";
import {
  type ClaimLeaf,
  formatAdoptConfirm,
  formatAdoptPreview,
  formatHistory,
  formatHistorySearch,
  formatImportPreview,
  formatImportResult,
  formatScan,
} from "./output.js";

type Dependencies = CommandContext["dependencies"];

const missingClient = () =>
  Effect.fail(new CliArgumentError("Session discovery is unavailable."));

/** The same `{ ok, result: { command, result } }` envelope as every command. */
const write = <TValue>(
  response: CliNodeResult<TValue>,
  context: CommandContext,
  output: {
    readonly command: string;
    readonly format: (value: TValue) => string;
  },
): number => {
  if (!response.ok) return reportError(response.error, context);
  const { value } = response;
  writeSuccess({ command: output.command, result: value }, context, () =>
    output.format(value),
  );
  return 0;
};

const required = <TName extends keyof Dependencies>(
  context: CommandContext,
  name: TName,
): Effect.Effect<NonNullable<Dependencies[TName]>, CliArgumentError> => {
  const operation = context.dependencies[name];
  return operation === undefined ? missingClient() : Effect.succeed(operation);
};

const failed = (context: CommandContext) => (error: unknown) =>
  Effect.sync(() =>
    reportError(
      {
        code:
          error instanceof CliArgumentError
            ? "invalid_argument"
            : "internal_error",
        message:
          error instanceof CliArgumentError
            ? error.message
            : "The discovery command failed.",
        retryable: false,
      },
      context,
    ),
  );

/** `maia import scan`. */
export const runScan = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = readScan(tokens);
    const list = yield* required(context, "listDiscoveredSessions");
    return write(yield* list(input), context, {
      command: "discovery.sessions.list",
      format: formatScan,
    });
  }).pipe(Effect.catch(failed(context)));

/** `maia session history read <session-id|claude:<id>|codex:<id>>`. */
export const runHistoryRead = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = readHistory(tokens);
    const read = yield* required(context, "readSessionHistory");
    return write(yield* read(input), context, {
      command: "session.history.read",
      format: formatHistory,
    });
  }).pipe(Effect.catch(failed(context)));

export const runHistorySearch = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = readHistorySearch(tokens);
    const search = yield* required(context, "searchSessionHistory");
    return write(yield* search(input), context, {
      command: "session.history.search",
      format: formatHistorySearch,
    });
  }).pipe(Effect.catch(failed(context)));

/** The handle of a piped preview and the digest the Node must find behind it. */
const confirmationOf = (
  leaf: ClaimLeaf,
  preview: object,
): SessionAdoptConfirmParameters => {
  const previewId: unknown = Reflect.get(preview, "previewId");
  const inputDigest: unknown = Reflect.get(preview, "inputDigest");
  if (
    typeof previewId !== "string" ||
    !previewId.startsWith("adopt_") ||
    typeof inputDigest !== "string"
  )
    throw new CliArgumentError(
      `The piped preview is invalid; pipe the output of 'maia --json session ${leaf} … --dry-run'.`,
    );
  return { inputDigest, previewId };
};

/**
 * One leaf over the adopt operations: `session adopt` names an ended vendor
 * session and its Workspace; `session attach` names a native session by its
 * runtime and id and claims it in place, without writing while another
 * driver holds it.
 */
type ClaimVariant = {
  readonly leaf: ClaimLeaf;
  /** The value options the leaf takes beside the ones both share. */
  readonly options: readonly string[];
  readonly question: string;
  readonly read: (
    parsed: ParsedOptions,
    context: CommandContext,
  ) => Parameters<NonNullable<Dependencies["previewSessionAdopt"]>>[0];
};

/** The leaf's options and how it confirms; a piped confirmation takes no session. */
const readClaimMode = (
  tokens: readonly string[],
  context: CommandContext,
  options: readonly string[],
) => {
  requireOneLabelPerOption(tokens);
  const parsed = parseOptionsWith(tokens, {
    allowed: new Set([
      "--command-id",
      "--label",
      "--name",
      "--permission",
      "--role",
      "--title",
      "--workspace",
      ...options,
    ]),
    allowedFlags: new Set([
      "--attest-ended",
      "--host-authority",
      ...TWO_PHASE_FLAGS,
    ]),
    repeatable: LABEL_OPTION,
  });
  const mode = readTwoPhaseMode(parsed.flags, context);
  if (mode === "confirm-stdin") requirePositionals(parsed.positionals, 0);
  return { mode, parsed };
};

/** The Node previews the claim, then a person confirms at the terminal, or `--confirm-stdin` confirms a piped preview. */
const runClaim =
  ({ leaf, options, question, read }: ClaimVariant) =>
  (tokens: readonly string[], context: CommandContext): CommandEffect =>
    Effect.gen(function* () {
      const { mode, parsed } = readClaimMode(tokens, context, options);
      const preview = yield* required(context, "previewSessionAdopt");
      const confirm = yield* required(context, "confirmSessionAdopt");
      return yield* runTwoPhase({
        confirm: (previewed) =>
          Effect.suspend(() => confirm(confirmationOf(leaf, previewed))),
        context,
        mode,
        preview: () =>
          Effect.suspend(() => preview(read(parsed, context))).pipe(
            Effect.map(refuseAlreadyAdopted),
          ),
        prompt: { describe: formatAdoptPreview(leaf), question },
        writeConfirm: (result) =>
          write(result, context, {
            command: "session.adopt.confirm",
            format: formatAdoptConfirm(leaf),
          }),
        writePreview: (result) =>
          write(result, context, {
            command: "session.adopt.preview",
            format: formatAdoptPreview(leaf),
          }),
      });
    }).pipe(Effect.catch(failed(context)));

/** `maia session adopt <claude|codex>:<native-id> --workspace <workspace-id>`. */
export const runAdopt = runClaim({
  leaf: "adopt",
  options: [],
  question: "Adopt this session?",
  read: readAdopt,
});

/** `maia session attach --runtime <executor-id> --external-id <id> [--cwd <dir>]`. */
export const runAttachNative = runClaim({
  leaf: "attach",
  options: ["--cwd", "--external-id", "--runtime"],
  question: "Attach this session in place?",
  read: (parsed, context) =>
    readAttach(parsed, context.io.cwd ?? process.cwd()),
});

/** The refusal `maia session adopt` has always printed for a native session a Maia Session holds. */
const refuseAlreadyAdopted = <TValue extends object>(
  response: CliNodeResult<SessionAdoptAlreadyAdopted | TValue>,
): CliNodeResult<TValue> =>
  response.ok && "alreadyAdopted" in response.value
    ? {
        error: {
          code: ADOPTION_REFUSED_ERROR_CODE,
          message: `Maia Session ${response.value.alreadyAdopted.sessionId} already adopted this session.`,
          retryable: false,
        },
        ok: false,
      }
    : (response as CliNodeResult<TValue>);

const IMPORT_INCOMPLETE = 1;

/** Reads `--from` for a preview and refuses it beside `--confirm-stdin`, which takes the piped preview. */
const readImportSource = (
  parsed: ReturnType<typeof parseOptions>,
  mode: ReturnType<typeof readTwoPhaseMode>,
): string => {
  const from = parsed.options.get("--from");
  if (mode === "confirm-stdin" && from !== undefined)
    throw new CliArgumentError(
      "Option '--from' belongs to the preview; '--confirm-stdin' takes the piped preview.",
    );
  if (mode !== "confirm-stdin" && from === undefined)
    throw new CliArgumentError("Option '--from' is required.");
  return from ?? "";
};

const importWriter =
  <TValue extends ImportPlan | ImportResult>(
    context: CommandContext,
    format: (value: TValue) => string,
    failure?: (value: TValue) => ProtocolError | undefined,
  ) =>
  (result: CliNodeResult<TValue>): number => {
    if (!result.ok) return reportError(result.error, context);
    const error = failure?.(result.value);
    writeSuccess(
      { command: "session.import", result: result.value },
      error === undefined ? context : { ...context, error, ok: false },
      () => format(result.value),
    );
    return error === undefined ? 0 : IMPORT_INCOMPLETE;
  };

const ok = <TValue>(value: TValue) => ({ ok: true as const, value });

const IMPORT_PROMPT = {
  describe: formatImportPreview,
  question: "Adopt these sessions?",
};

const readImportArguments = (
  tokens: readonly string[],
  context: CommandContext,
) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--from"]),
    new Set(TWO_PHASE_FLAGS),
  );
  requirePositionals(parsed.positionals, 0);
  const mode = readTwoPhaseMode(parsed.flags, context);
  return { from: readImportSource(parsed, mode), mode };
};

/**
 * `maia session import --from <file>`: previews every manifest entry with
 * the adopt operations, then confirms the previews it saved. The preview
 * is one JSON artifact; `--confirm-stdin` takes it back and never reads the
 * manifest again.
 */
export const runImport = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { from, mode } = readImportArguments(tokens, context);
    const previewAdopt = yield* required(context, "previewSessionAdopt");
    const confirmAdopt = yield* required(context, "confirmSessionAdopt");
    return yield* runTwoPhase({
      confirm: (piped) =>
        Effect.suspend(() =>
          confirmImport(readImportPlan(piped), confirmAdopt),
        ).pipe(Effect.map(ok)),
      context,
      mode,
      preview: () =>
        readManifestFile(from).pipe(
          Effect.flatMap(parseManifest),
          Effect.flatMap((entries) => previewImport(entries, previewAdopt)),
          Effect.map(ok),
        ),
      prompt: IMPORT_PROMPT,
      writeConfirm: importWriter(context, formatImportResult, firstFailure),
      writePreview: importWriter(context, formatImportPreview),
    });
  }).pipe(Effect.catch(failed(context)));
