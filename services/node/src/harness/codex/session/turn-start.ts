import { parseSessionCommandLine } from "@maiaos/protocol";
import { Deferred, Effect, Ref } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type {
  ConversationAttachment,
  ConversationTurnSettings,
} from "../../conversation/index.js";
import { CodexTurnUsage } from "../items/index.js";
import { readCodexModelDefault } from "../models/index.js";
import { codexTurnBudget } from "../session-channel/index.js";
import { codexTurnInput } from "../session-protocol/index.js";

import type { AppliedEffort } from "./open-thread.js";
import {
  holdRequest,
  observedBy,
  type PromptContext,
  reportingSignals,
} from "./prompt-context.js";
import {
  type TurnDeferreds,
  turnRouteHandler,
  type TurnState,
} from "./turn-state.js";

export type PromptInput = {
  readonly attachments?: readonly ConversationAttachment[];
  readonly message: string;
  readonly requestId: string;
  readonly settings?: ConversationTurnSettings;
  readonly turnId: string;
};

export const freshTurnState = (
  usage: CodexTurnUsage = new CodexTurnUsage(),
  model?: string,
): TurnState => ({
  declared: Deferred.makeUnsafe(),
  ended: false,
  held: 0,
  lastText: "",
  limited: false,
  replayable: true,
  ...(model === undefined ? {} : { model }),
  progressed: Deferred.makeUnsafe(),
  retried: false,
  retrying: Deferred.makeUnsafe(),
  stopped: Deferred.makeUnsafe(),
  usage,
});

/** The model the turn runs: what the Session holds now, else its launch model. */
const turnModel = (context: PromptContext, input: PromptInput) =>
  input.settings?.model ?? context.activation.executor.model;

/**
 * A concrete effort on a turn persists in the thread. Clearing it in Maia
 * means explicitly sending the model's default from this account's catalogue.
 */
const effortFor = Effect.fn("CodexSession.effortFor")(function* (
  context: PromptContext,
  input: PromptInput,
) {
  const explicit =
    input.settings === undefined
      ? context.activation.executor.effort
      : input.settings.effort;
  if (explicit !== undefined) return { value: explicit };
  if (input.settings?.useDefaultEffort !== true) return;

  const applied = yield* Ref.get(context.appliedEffort);
  const model = turnModel(context, input) ?? context.openedModel;
  if (model !== undefined && applied?.defaultFor === model) return;
  const value = yield* readCodexModelDefault(context.channel, model);
  return { ...(model === undefined ? {} : { defaultFor: model }), value };
});

type StartRequest = {
  readonly effort?: AppliedEffort;
  readonly rpc: { readonly method: string; readonly params: object };
};

const reviewRequest = (threadId: string, instructions?: string) => ({
  method: "review/start",
  params: {
    delivery: "inline",
    target:
      instructions === undefined
        ? { type: "uncommittedChanges" }
        : { instructions, type: "custom" },
    threadId,
  },
});

/** Native review and compaction have their own requests. Normal turns carry the Session's settings. */
export const startRequest = Effect.fn("CodexSession.startRequest")(function* (
  context: PromptContext,
  input: PromptInput,
): Effect.fn.Return<StartRequest, NodeRuntimeError> {
  const { threadId } = context;
  const command = parseSessionCommandLine(input.message);
  if (command?.name === "compact")
    return { rpc: { method: "thread/compact/start", params: { threadId } } };
  if (command?.name === "review")
    return { rpc: reviewRequest(threadId, command.arguments) };
  const effort = yield* effortFor(context, input);
  const model = input.settings?.model;
  return {
    ...(effort === undefined ? {} : { effort }),
    rpc: {
      method: "turn/start",
      params: {
        ...(effort === undefined ? {} : { effort: effort.value }),
        input: codexTurnInput(input.message, input.attachments),
        ...(model === undefined ? {} : { model }),
        threadId,
      },
    },
  };
});

const freshDeferreds = (): TurnDeferreds => ({
  accepted: Deferred.makeUnsafe(),
  settled: Deferred.makeUnsafe(),
  steers: new Map(),
});

export const startTurn = (
  context: PromptContext,
  input: PromptInput,
  rpc: StartRequest["rpc"],
) => {
  context.usage.begin();
  const state = freshTurnState(context.usage, turnModel(context, input));
  const deferreds = freshDeferreds();
  const startId = context.channel.nextId();
  const compaction = isCompaction(input.message);
  const handler = reportingSignals(
    context,
    { compaction, id: input.turnId },
    turnRouteHandler(state, deferreds, { compaction, id: startId }),
  );
  const route = context.channel.route({
    budget: codexTurnBudget,
    onFailure: (failure) => {
      Deferred.doneUnsafe(deferreds.accepted, failure);
      Deferred.doneUnsafe(deferreds.settled, failure);
    },
    onRecord: observedBy(context, state, handler),
    onRequest: holdRequest(context, state, input.turnId),
  });
  context.channel.send({ id: startId, ...rpc });
  return { deferreds, route, state };
};

export const isCompaction = (message: string) =>
  parseSessionCommandLine(message)?.name === "compact";
