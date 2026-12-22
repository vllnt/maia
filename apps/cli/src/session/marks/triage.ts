import type {
  SessionReadMarkResult,
  SessionSnoozeClearResult,
  SessionSnoozeSetResult,
} from "@maiaos/sdk";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import {
  type OutputContext,
  writeNodeResult,
} from "../../command-line/emit/index.js";
import {
  CliArgumentError,
  parseOptions,
  readDuration,
  requirePositionals,
} from "../../command-line/input/index.js";
import {
  type CliNodeEffect,
  commandIdentifier,
} from "../../local-node/index.js";

import type { SessionMarks } from "./record/index.js";

type TriageOperations = Pick<
  SessionMarks,
  "clearSessionSnooze" | "markSessionRead" | "setSessionSnooze"
>;

/** What this command needs of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = OutputContext & {
  readonly dependencies: Partial<TriageOperations>;
};

type TriageMethod =
  "session.read.mark" | "session.snooze.clear" | "session.snooze.set";

type TriageAnswer =
  SessionReadMarkResult | SessionSnoozeClearResult | SessionSnoozeSetResult;

type TriageResult = {
  readonly delivery: string;
  readonly receipt: unknown;
  readonly sessionId: string;
  readonly snoozedUntil?: string;
  readonly unread: boolean;
};

const presenterOf = (command: TriageMethod) => ({
  toResult: ({
    delivery,
    receipt,
    triage,
  }: TriageAnswer): {
    readonly command: TriageMethod;
    readonly result: TriageResult;
  } => ({ command, result: { delivery, receipt, ...triage } }),
  toText: ({ result }: { readonly result: TriageResult }) =>
    `${result.sessionId}\t${result.snoozedUntil === undefined ? "awake" : `snoozed until ${result.snoozedUntil}`}\t${result.unread ? "unread" : "read"}\n`,
});

/** A snooze of at least a minute and at most 30 days, written as a duration. */
const SNOOZE_RANGE = { max: 30 * 86_400, min: 60 } as const;

/** `--until` as an exact time: a duration such as `1h` counts from this machine's clock. */
const readUntil = (value: string | undefined): Effect.Effect<string> => {
  if (value === undefined)
    throw new CliArgumentError("Option '--until' is required.");
  if (!/^\d+[a-z]$/u.test(value)) return Effect.succeed(value);
  const seconds = readDuration(value, "--until", SNOOZE_RANGE);
  return Effect.map(Clock.currentTimeMillis, (now) =>
    new Date(now + seconds * 1000).toISOString(),
  );
};

/** One triage request as the tokens name it: the Session, the command ID option and a snooze's time. */
type TriageRequest = {
  readonly commandId?: string;
  readonly method: TriageMethod;
  readonly sessionId: string;
  readonly until: Effect.Effect<string>;
};

const readTriage = (
  method: TriageMethod,
  tokens: readonly string[],
): TriageRequest => {
  const snooze = method === "session.snooze.set";
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", ...(snooze ? ["--until"] : [])]),
    new Set(),
  );
  requirePositionals(parsed.positionals, 1);
  const commandId = parsed.options.get("--command-id");
  return {
    ...(commandId === undefined ? {} : { commandId }),
    method,
    sessionId: parsed.positionals[0] ?? "",
    until: snooze
      ? readUntil(parsed.options.get("--until"))
      : Effect.succeed(""),
  };
};

/** The Node operation of one triage request; a snooze first resolves its time. */
const send = (
  operations: TriageOperations,
  { method, sessionId, until }: TriageRequest,
  commandId: string,
): CliNodeEffect<TriageAnswer> => {
  if (method === "session.read.mark")
    return operations.markSessionRead({ commandId, sessionId });
  if (method === "session.snooze.clear")
    return operations.clearSessionSnooze({ commandId, sessionId });
  return Effect.flatMap(until, (at) =>
    operations.setSessionSnooze({ commandId, sessionId, until: at }),
  );
};

/** Sends one triage operation on the Session the tokens name, then prints its triage. */
const runTriage = (
  method: TriageMethod,
  tokens: readonly string[],
  context: CommandContext,
) => {
  const request = readTriage(method, tokens);
  const { clearSessionSnooze, markSessionRead, setSessionSnooze } =
    context.dependencies;
  if (
    clearSessionSnooze === undefined ||
    markSessionRead === undefined ||
    setSessionSnooze === undefined
  )
    return Effect.die(new Error("Missing the Session triage operations."));
  const operations = { clearSessionSnooze, markSessionRead, setSessionSnooze };
  return commandIdentifier(request.commandId).pipe(
    Effect.flatMap((commandId) => send(operations, request, commandId)),
    Effect.map((result) =>
      writeNodeResult(result, context, presenterOf(method)),
    ),
  );
};

/** `maia session read <session-id>`: marks the Session read for the person. */
export const runSessionRead = (
  tokens: readonly string[],
  context: CommandContext,
) => runTriage("session.read.mark", tokens, context);

/**
 * `maia session snooze <session-id> --until <time|duration>`: hides the
 * Session from the person's list until then, or until it needs them.
 */
export const runSessionSnooze = (
  tokens: readonly string[],
  context: CommandContext,
) => runTriage("session.snooze.set", tokens, context);

/** `maia session unsnooze <session-id>`: ends the person's snooze of the Session. */
export const runSessionUnsnooze = (
  tokens: readonly string[],
  context: CommandContext,
) => runTriage("session.snooze.clear", tokens, context);
