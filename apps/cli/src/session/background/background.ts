import {
  sessionBackgroundCancelConfirmParametersSchema,
  type SessionBackgroundCancelConfirmResult,
  type SessionBackgroundCancelPreviewResult,
  type SessionBackgroundListResult,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  cell,
  fields,
  type NodeResultPresenter,
  type OutputContext,
  tab,
  writeNodeResult,
} from "../../command-line/emit/index.js";
import {
  CliArgumentError,
  type OptionSpec,
  type ParsedOptions,
  parseOptionsWith,
  requirePositionals,
} from "../../command-line/input/index.js";
import {
  confirmParameters,
  readTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
} from "../../command-line/two-phase/index.js";
import { commandIdentifier } from "../../local-node/index.js";

import type { SessionBackground } from "./client.js";

type Listed = SessionBackgroundListResult;
type Previewed = SessionBackgroundCancelPreviewResult;
type Confirmed = SessionBackgroundCancelConfirmResult;

/** The part of the CLI's context the background leaves read: where they write and the Node they address. */
export type BackgroundContext = OutputContext & {
  readonly dependencies: Partial<SessionBackground>;
};

const LIST_OPTIONS: OptionSpec = {
  allowed: new Set(["--session"]),
  allowedFlags: new Set(),
  repeatable: new Set(),
};

const STOP_OPTIONS: OptionSpec = {
  allowed: new Set(["--command-id", "--session"]),
  allowedFlags: new Set(TWO_PHASE_FLAGS),
  repeatable: new Set(),
};

const sessionOf = (parsed: ParsedOptions): string => {
  const sessionId = parsed.options.get("--session");
  if (sessionId === undefined)
    throw new CliArgumentError("Option '--session' is required.");
  return sessionId;
};

const backgroundOf = (context: BackgroundContext): SessionBackground => {
  const {
    confirmSessionBackgroundCancel,
    listSessionBackgroundJobs,
    previewSessionBackgroundCancel,
  } = context.dependencies;
  if (
    confirmSessionBackgroundCancel === undefined ||
    listSessionBackgroundJobs === undefined ||
    previewSessionBackgroundCancel === undefined
  )
    throw new CliArgumentError("Background jobs are unavailable.");
  return {
    confirmSessionBackgroundCancel,
    listSessionBackgroundJobs,
    previewSessionBackgroundCancel,
  };
};

type Job = Listed["jobs"][number];

/** One row per job: ID, kind, state, mark and stop, start, then the label. */
const jobRow = (job: Job): string =>
  tab([
    job.id,
    job.kind,
    job.state,
    job.marked ? "waits" : "-",
    job.stoppable ? "stoppable" : "-",
    job.startedAt,
    cell(job.label),
  ]);

const listText = ({ result }: { readonly result: Listed }): string => {
  if (!result.observed)
    return "No harness of this Session runs on this Node, so it shows no background job.\n";
  if (result.jobs.length === 0) return "No background jobs.\n";
  const running = result.jobs.filter(({ state }) => state === "running");
  return [
    `Working · ${String(running.length)} background job${running.length === 1 ? "" : "s"}`,
    ...result.jobs.map(jobRow),
    "",
  ].join("\n");
};

const listed: NodeResultPresenter<
  Listed,
  { readonly command: "session.background.list"; readonly result: Listed }
> = {
  toResult: (value) => ({ command: "session.background.list", result: value }),
  toText: listText,
};

const previewText = (preview: Previewed): string =>
  fields([
    ["Session", preview.sessionId],
    ["Job", preview.job.id],
    ["Kind", preview.job.kind],
    ["Label", preview.job.label],
    ["Started", preview.job.startedAt],
    ["Command", preview.commandId],
    ["Valid until", preview.validUntil],
  ]);

const previewed: NodeResultPresenter<
  Previewed,
  {
    readonly command: "session.background.cancel.preview";
    readonly result: Previewed;
  }
> = {
  toResult: (value) => ({
    command: "session.background.cancel.preview",
    result: value,
  }),
  toText: ({ result }) => previewText(result),
};

const confirmed: NodeResultPresenter<
  Confirmed,
  {
    readonly command: "session.background.cancel.confirm";
    readonly result: Confirmed;
  }
> = {
  toResult: (value) => ({
    command: "session.background.cancel.confirm",
    result: value,
  }),
  toText: ({ result }) =>
    fields([
      ["Session", result.sessionId],
      ["Stopped", result.jobId],
      ["Receipt", result.receipt.receiptId],
      ["Delivery", result.delivery],
    ]),
};

/**
 * `maia session background list --session <session-id>`: the jobs a Session's harness
 * still runs after its turn ended, and those that ended a short while ago, as the Node
 * observes them now.
 */
export const runSessionBackgroundList = (
  tokens: readonly string[],
  context: BackgroundContext,
): Effect.Effect<number, CliArgumentError, SecureRandom.SecureRandom> =>
  Effect.gen(function* () {
    const parsed = parseOptionsWith(tokens, LIST_OPTIONS);
    requirePositionals(parsed.positionals, 0);
    const result = yield* backgroundOf(context).listSessionBackgroundJobs({
      sessionId: sessionOf(parsed),
    });
    return writeNodeResult(result, context, listed);
  });

/** The two-phase mode; a piped preview carries everything, so it takes no other input. */
const readStopMode = (parsed: ParsedOptions, context: BackgroundContext) => {
  const mode = readTwoPhaseMode(parsed.flags, context);
  if (
    mode === "confirm-stdin" &&
    (parsed.positionals.length > 0 || parsed.options.size > 0)
  )
    throw new CliArgumentError(
      "A piped preview carries its Session, job and command ID: give '--confirm-stdin' alone.",
    );
  return mode;
};

const previewStop = (node: SessionBackground, parsed: ParsedOptions) => {
  requirePositionals(parsed.positionals, 1);
  const sessionId = sessionOf(parsed);
  const [jobId = ""] = parsed.positionals;
  return Effect.flatMap(
    commandIdentifier(parsed.options.get("--command-id")),
    (commandId) =>
      node.previewSessionBackgroundCancel({
        commandId,
        jobId,
        sessionId,
      }),
  );
};

/**
 * `maia session background stop <job-id> --session <session-id>`: the Node previews
 * the one running job a stop ends, then a person confirms, and the Session's
 * harness stops that one job through its own per-job stop.
 */
export const runSessionBackgroundStop = (
  tokens: readonly string[],
  context: BackgroundContext,
): Effect.Effect<number, CliArgumentError, SecureRandom.SecureRandom> => {
  const parsed = parseOptionsWith(tokens, STOP_OPTIONS);
  const mode = readStopMode(parsed, context);
  const node = backgroundOf(context);
  return runTwoPhase({
    confirm: (preview) =>
      Effect.flatMap(
        confirmParameters(
          sessionBackgroundCancelConfirmParametersSchema,
          preview,
          ["job"],
        ),
        node.confirmSessionBackgroundCancel,
      ),
    context,
    mode,
    preview: () => previewStop(node, parsed),
    prompt: {
      describe: previewText,
      question: "Stop this background job?",
    },
    writeConfirm: (result) => writeNodeResult(result, context, confirmed),
    writePreview: (result) => writeNodeResult(result, context, previewed),
  });
};
