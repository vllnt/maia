import type {
  LocalNodeCallResult,
  ReceiptGetResult,
  Session,
  SessionStartResult,
  TurnSendResult,
} from "@maiaos/sdk";
import type * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";

import {
  fields,
  type OutputContext,
  writeNodeResult,
} from "../../command-line/emit/index.js";
import {
  CliArgumentError,
  parseOptions,
  requirePositionals,
} from "../../command-line/input/index.js";
import {
  type CliNodeCall,
  type CliNodeEffect,
  commandIdentifier,
} from "../../local-node/index.js";

type Step = {
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly sessionId: string;
};

/** What `session fork` and `session switch` ask of the Node; naming it keeps the commands out of the command-tree cycle. */
export type ForkDependencies = {
  readonly awaitSessionRunning?: (input: {
    readonly deadlineMilliseconds: number;
    readonly sessionId: string;
  }) => CliNodeEffect<Session>;
  readonly call?: CliNodeCall;
  readonly getReceipt: (commandId: string) => CliNodeEffect<ReceiptGetResult>;
  readonly sendTurn: (
    input: Step & { readonly prompt: string },
  ) => CliNodeEffect<TurnSendResult>;
  readonly startSession: (input: Step) => CliNodeEffect<SessionStartResult>;
};

export type ForkContext = OutputContext & {
  readonly dependencies: ForkDependencies;
};
type Fork =
  | LocalNodeCallResult<"session.fork">
  | LocalNodeCallResult<"session.switch.confirm">;
type Wired = Required<ForkDependencies>;

/** The dependencies a successor Session needs, or the usage error that names the unavailable command. */
export const wireSuccessor = (
  dependencies: ForkDependencies,
  command: string,
): Wired => {
  const { awaitSessionRunning, call } = dependencies;
  if (awaitSessionRunning === undefined || call === undefined)
    throw new CliArgumentError(`${command} is unavailable.`);
  return { ...dependencies, awaitSessionRunning, call };
};

/** What `session fork` and `session switch` report: the new Session, its path and the turn that carries the handoff. */
const withTurn = (
  { delivery, path, session, sourceSessionId }: Fork,
  turnId: string,
) =>
  ({
    ok: true,
    value: { delivery, path, sessionId: session.id, sourceSessionId, turnId },
  }) as const;
export type Forked = ReturnType<typeof withTurn>["value"];

const notRunning = (session: Session, commandId: string) =>
  ({
    error: {
      code: "storage_conflict",
      message: `The new Session ${session.id} is ${session.state}, not running: retry with command ID ${commandId} once it runs.`,
      retryable: session.state === "starting",
    },
    ok: false,
  }) as const;

/** Starts the new Session and waits until it runs. */
const startForked = (
  dependencies: Wired,
  commandId: string,
  { session }: Fork,
): CliNodeEffect<Session> =>
  Effect.gen(function* () {
    const started = yield* dependencies.startSession({
      commandId: `${commandId}.start`,
      expectedRevision: session.revision,
      sessionId: session.id,
    });
    if (!started.ok) return started;
    const running = yield* dependencies.awaitSessionRunning({
      deadlineMilliseconds: 120_000,
      sessionId: session.id,
    });
    if (!running.ok || running.value.state === "running") return running;
    return notRunning(running.value, commandId);
  });

/** Sends the handoff as the first turn; a retry that finds the send recorded sends nothing. */
const handOff = (
  dependencies: Wired,
  forked: Fork,
  send: Omit<Step, "sessionId">,
): CliNodeEffect<Forked> =>
  Effect.gen(function* () {
    const sent = yield* dependencies.getReceipt(send.commandId);
    if (sent.ok) return withTurn(forked, sent.value.receipt.target.id);
    if (sent.error.code !== "resource_not_found") return sent;
    const turn = yield* dependencies.sendTurn({
      ...send,
      prompt: forked.handoff,
      sessionId: forked.session.id,
    });
    return turn.ok ? withTurn(forked, turn.value.turn.id) : turn;
  });

/** Starts the new Session and sends the handoff as its first turn; the command ID derives the IDs of both steps, so a retry repeats neither. */
export const startAndHandOff = (
  dependencies: Wired,
  commandId: string,
  forked: Fork,
): CliNodeEffect<Forked> =>
  Effect.gen(function* () {
    const running = yield* startForked(dependencies, commandId, forked);
    if (!running.ok) return running;
    return yield* handOff(dependencies, forked, {
      commandId: `${commandId}.send`,
      expectedRevision: running.value.revision,
    });
  });

const forkAndHandOff = (
  dependencies: Wired,
  commandId: string,
  sessionId: string,
): CliNodeEffect<Forked> =>
  Effect.gen(function* () {
    const forked = yield* dependencies.call("session.fork", {
      commandId,
      sessionId,
    });
    if (!forked.ok) return forked;
    return yield* startAndHandOff(dependencies, commandId, forked.value);
  });

/** `maia session fork <session-id> [--command-id <id>]`: a new Session whose first turn carries the source's turns. */
export const runSessionFork = (
  tokens: readonly string[],
  context: ForkContext,
): Effect.Effect<number, CliArgumentError, Crypto.Crypto> => {
  const parsed = parseOptions(tokens, new Set(["--command-id"]));
  requirePositionals(parsed.positionals, 1);
  const dependencies = wireSuccessor(context.dependencies, "Session fork");
  return Effect.gen(function* () {
    const commandId = yield* commandIdentifier(
      parsed.options.get("--command-id"),
    );
    const result = yield* forkAndHandOff(
      dependencies,
      commandId,
      parsed.positionals[0] ?? "",
    );
    return writeNodeResult(result, context, {
      toResult: (value) => ({
        command: "session.fork" as const,
        result: value,
      }),
      toText: ({ result: forked }) => fields(Object.entries(forked)),
    });
  });
};
