import {
  type ConnectionGithubCreateParameters,
  connectionGithubCreateParametersSchema,
  prChecksRerunConfirmParametersSchema,
  type PrChecksRerunPreviewResult,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import {
  CliArgumentError,
  parseOptionsWith,
  recoverStdin,
  requirePositionals,
} from "../command-line/input/index.js";
import {
  confirmParameters,
  readTwoPhaseMode,
  runTwoPhase,
} from "../command-line/two-phase/index.js";
import type { CliNodeResult } from "../local-node/index.js";

import type { GithubCliDependencies } from "./client.js";
import {
  GITHUB_OPTIONS,
  readGithubConnectionCreate,
  readGithubConnectionRevoke,
  readGithubConnectionShow,
  readPrChecksLogs,
  readPrChecksRerun,
  readPrLink,
  readPrStatus,
  readPrUnlink,
  readPrWatch,
} from "./input.js";
import { formatGithubResult, type GithubResult } from "./output/index.js";

/** What the GitHub leaves need of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: GithubCliDependencies;
};

type CommandEffect = Effect.Effect<
  number,
  CliArgumentError,
  SecureRandom.SecureRandom
>;

const write =
  (context: CommandContext) =>
  (result: CliNodeResult<GithubResult>): number =>
    writeNodeResult(result, context, {
      toResult: (value) => ({ command: value.method, result: value }),
      toText: formatGithubResult,
    });

const unavailable = () => Effect.die(new Error("Missing GitHub client."));

const INVALID_CREATE =
  "Invalid GitHub Connection: '--name' uses lower-case letters, digits and dashes; '--app-id' and '--installation-id' are positive integers; standard input holds the App's PEM private key, 4096 characters at most.";

const readKey = (context: CommandContext) => {
  const { stdin } = context.io;
  return stdin === undefined
    ? Effect.fail(new CliArgumentError("Standard input is unavailable."))
    : recoverStdin(
        stdin({ label: "private key", maxBytes: 8 * 1024, maxChunks: 8 }),
        () =>
          new CliArgumentError(
            "Maia could not read the key from standard input.",
          ),
      );
};

/** The whole request, checked here so a refusal names the rules, never the key. */
const createParameters = (
  input: Omit<ConnectionGithubCreateParameters, "privateKey">,
  privateKey: string,
) => {
  const parameters = connectionGithubCreateParametersSchema.safeParse({
    ...input,
    privateKey: privateKey.trim(),
  });
  return parameters.success
    ? Effect.succeed(parameters.data)
    : Effect.fail(new CliArgumentError(INVALID_CREATE));
};

/**
 * A key that failed to store names the command id, so running the same
 * command with it finishes the Connection instead of refusing the name.
 */
const withRetryHint = (
  result: CliNodeResult<GithubResult>,
  commandId: string,
): CliNodeResult<GithubResult> =>
  !result.ok && result.error.code === "storage_failed"
    ? {
        ...result,
        error: {
          ...result.error,
          message: `${result.error.message} Retry: the same command with --command-id ${commandId}.`,
        },
      }
    : result;

/**
 * `maia connection github create`: the App's key comes on standard input,
 * never as an argument, so it stays out of the shell history and the process
 * list. The Node keeps it in its secret store and returns none of it.
 */
export const runGithubConnectionCreate = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const create = context.dependencies.createGithubConnection;
    if (create === undefined) return yield* unavailable();
    const input = yield* readGithubConnectionCreate(tokens);
    const parameters = yield* createParameters(input, yield* readKey(context));
    const result = yield* create(parameters);
    if (
      result.ok &&
      result.value.method === "connection.github.create" &&
      result.value.keyCustody === "kept" &&
      !context.json
    )
      context.io.stderr(
        "The Connection already had a key; it keeps that key and ignored the one on stdin.\n",
      );
    return write(context)(withRetryHint(result, parameters.commandId));
  });

/** `maia connection github show [<connection-id>]`. */
export const runGithubConnectionShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const show = context.dependencies.showGithubConnections;
    if (show === undefined) return yield* unavailable();
    return write(context)(yield* show(readGithubConnectionShow(tokens)));
  });

/** `maia connection github revoke <connection-id> --expected-revision <revision>`. */
export const runGithubConnectionRevoke = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const revoke = context.dependencies.revokeGithubConnection;
    if (revoke === undefined) return yield* unavailable();
    return write(context)(
      yield* revoke(yield* readGithubConnectionRevoke(tokens)),
    );
  });

/**
 * `maia pr link <session-id> <url>`, or `--repository <owner/name> --number
 * <n>`; without a Connection the Node reads through the host's `gh`. One pull
 * request per call: a Session holds up to five, each its own change and receipt.
 */
export const runPrLink = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const link = context.dependencies.linkPullRequest;
    if (link === undefined) return yield* unavailable();
    return write(context)(yield* link(yield* readPrLink(tokens)));
  });

/** `maia pr unlink <link-id> --expected-revision <revision>`: the Node stops showing and watching it; its history stays. */
export const runPrUnlink = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const unlink = context.dependencies.unlinkPullRequest;
    if (unlink === undefined) return yield* unavailable();
    return write(context)(yield* unlink(yield* readPrUnlink(tokens)));
  });

/** `maia pr status <session-id>`. */
export const runPrStatus = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const status = context.dependencies.showPullRequestStatus;
    if (status === undefined) return yield* unavailable();
    return write(context)(yield* status(readPrStatus(tokens)));
  });

/** What `pr watch` says of a host-authority Session: the Node refuses each wake, since a person alone prompts it. */
const hostSessionWakeNote = (sessionId: string): string =>
  `Note: Session ${sessionId} has host authority, which only a person prompts. The Node records each wake of this pull request as refused, and 'maia pr status' counts it as skipped.\n`;

/**
 * Says, after a watch turned on, that the Node will refuse the Session's
 * wakes when it has host authority. The watch stands either way; a Session the
 * CLI cannot read gets no note.
 */
const noteHostSession = (context: CommandContext, sessionId: string) =>
  Effect.gen(function* () {
    const show = context.dependencies.showWatchedSession;
    if (show === undefined || context.json) return;
    const shown = yield* show(sessionId);
    if (shown.ok && shown.value.session.containment === "none")
      context.io.stderr(hostSessionWakeNote(sessionId));
  });

/** `maia pr watch <link-id> --expected-revision <revision> [--author <login>...] [--off]`. */
export const runPrWatch = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const watch = context.dependencies.watchPullRequest;
    if (watch === undefined) return yield* unavailable();
    const result = yield* watch(yield* readPrWatch(tokens));
    const code = write(context)(result);
    if (
      result.ok &&
      result.value.method === "pr.watch" &&
      result.value.link.watching
    )
      yield* noteHostSession(context, result.value.link.sessionId);
    return code;
  });

/** `maia pr checks log read <link-id> [--check-run <check-run-id>]`: an agent reads these too. */
export const runPrChecksLogs = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const read = context.dependencies.readPullRequestCheckLogs;
    if (read === undefined) return yield* unavailable();
    return write(context)(yield* read(readPrChecksLogs(tokens)));
  });

/** What a rerun confirmation takes of its preview: the digest, proof and expiry it bound. */
const confirmRerunOf = (previewed: object) =>
  confirmParameters(prChecksRerunConfirmParametersSchema, previewed, [
    "headSha",
    "runs",
    "scope",
  ]);

const describeRerun = (preview: PrChecksRerunPreviewResult): string =>
  formatGithubResult({ command: preview.method, result: preview });

/** `--confirm-stdin` takes the link and the command ID from the piped preview alone. */
const requirePipedConfirmation = (
  parsed: ReturnType<typeof parseOptionsWith>,
): void => {
  requirePositionals(parsed.positionals, 0);
  if (parsed.options.has("--command-id"))
    throw new CliArgumentError(
      "'--confirm-stdin' confirms the piped preview's own command ID; leave out '--command-id'.",
    );
};

/**
 * `maia pr checks rerun <link-id>`: the preview names the failed runs and
 * which of them Actions reruns; a person confirms within two minutes, and the
 * Node reads the head again before it asks the code host.
 */
export const runPrChecksRerun = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptionsWith(tokens, GITHUB_OPTIONS.rerun);
    const mode = readTwoPhaseMode(parsed.flags, context);
    if (mode === "confirm-stdin") requirePipedConfirmation(parsed);
    const {
      confirmPullRequestChecksRerun: confirm,
      previewPullRequestChecksRerun: preview,
    } = context.dependencies;
    if (confirm === undefined || preview === undefined)
      return yield* unavailable();
    return yield* runTwoPhase({
      confirm: (previewed: object) =>
        Effect.flatMap(confirmRerunOf(previewed), confirm),
      context,
      mode,
      preview: () => Effect.flatMap(readPrChecksRerun(parsed), preview),
      prompt: {
        describe: describeRerun,
        question: "Rerun these failed checks and the jobs that depend on them?",
      },
      writeConfirm: write(context),
      writePreview: write(context),
    });
  });
