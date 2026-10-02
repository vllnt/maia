/* eslint-disable max-lines-per-function, max-params -- Retained preview authority and its exact scope fence form one bounded adapter. */
import {
  createLocalNodeClient,
  MaiaClientError,
  turnSendResultSchema,
} from "@maiaos/sdk";
import {
  createVoiceOrchestratorClient,
  type VoiceOrchestratorClient,
  voiceOrchestratorContextShowResultSchema,
} from "@maiaos/sdk/voice-orchestrator";
import { invoke } from "@tauri-apps/api/core";
import type { Context as EffectContext } from "effect";
import { Effect } from "effect";

import type {
  ManagedTurnPrepared,
  ManagedTurnService,
  ManagedTurnVoicePreparation,
} from "../../features/voice/managed-turn/index.ts";
import { nextUuid } from "../runtime/index.ts";

import { makeDesktopManagedSessionReads } from "./managed-session.ts";
import {
  type DesktopTerminalInvoke,
  makeDesktopTerminalTransport,
} from "./terminal.ts";

type Client = ReturnType<typeof createLocalNodeClient>;
type Context = Pick<
  Awaited<ReturnType<Client["showWorkspaceContext"]>>,
  "context"
>;
type VoiceContext = Awaited<
  ReturnType<VoiceOrchestratorClient["showVoiceOrchestratorContext"]>
>;
type Preview = Awaited<ReturnType<Client["previewVoiceManagedTurn"]>>;
type PreviewParameters = Parameters<Client["previewVoiceManagedTurn"]>[0];
type DesktopManagedTurnPending = Readonly<
  Pick<Preview, "commandId" | "expiresAt" | "sessionId" | "turnInput">
>;
const failure = () =>
  new MaiaClientError(
    "invalid_response",
    "Managed turn selection or scope changed.",
  );
const managedId = Effect.map(nextUuid, (uuid) => `managed_${uuid}`);
const boundary = <T>(run: (signal: AbortSignal) => Promise<T>) =>
  Effect.tryPromise({
    catch: (error) =>
      error instanceof MaiaClientError
        ? error
        : new MaiaClientError("transport_failure", "Managed turn unavailable."),
    try: run,
  });

/** A native invocation is NOT proof of a human click.
 * The trusted UI binds confirm to an explicit action on this exact pending object.
 * One pending preview per adapter; no automatic dispatch, retry, or recovery queue.
 */
export const createDesktopManagedTurnService = (
  expected: Context,
): EffectContext.Service.Shape<typeof ManagedTurnService> | undefined => {
  if (!("__TAURI_INTERNALS__" in globalThis)) return undefined;
  return makeDesktopManagedTurnService(invoke, expected);
};

export const makeDesktopManagedTurnService = (
  invokeNative: DesktopTerminalInvoke,
  expected: Context,
): EffectContext.Service.Shape<typeof ManagedTurnService> => {
  const prepareCaptured = ({
    context: voice,
    selection,
    toolCallId,
    utterance,
  }: ManagedTurnVoicePreparation): Effect.Effect<
    ManagedTurnPrepared,
    unknown
  > =>
    Effect.gen(function* () {
      const adapter = makeDesktopManagedTurnAdapter(
        invokeNative,
        expected,
        voice,
        {
          revision: selection.revision,
          sessionId: selection.id,
        },
      );
      const pending = yield* adapter.prepareVoice(toolCallId, utterance);
      return {
        confirm: () =>
          adapter.confirm(pending).pipe(
            Effect.map((result) => ({
              receiptId: result.receipt.receiptId,
              turnId: result.turn.id,
            })),
          ),
        recover: () => adapter.recover(pending),
        summary: {
          commandId: pending.commandId,
          expiresAt: pending.expiresAt,
          revision: selection.revision,
          sessionId: pending.sessionId,
          text: pending.turnInput,
        },
      };
    });
  return {
    prepare: (selection, text) =>
      Effect.gen(function* () {
        const voiceClient = createVoiceOrchestratorClient(
          makeDesktopTerminalTransport(invokeNative),
        );
        const messageId = yield* managedId;
        const voice = yield* boundary((signal) =>
          voiceClient.showVoiceOrchestratorContext({}, { messageId, signal }),
        );
        return yield* prepareCaptured({
          context: voice,
          selection,
          toolCallId: yield* managedId,
          utterance: text,
        });
      }),
    prepareVoice: prepareCaptured,
    show: (submitted) =>
      Effect.gen(function* () {
        const retained = { ...submitted };
        const reads = makeDesktopManagedSessionReads(invokeNative, expected);
        const client = createLocalNodeClient(
          makeDesktopTerminalTransport(invokeNative),
        );
        // Session progress advances revisions. Reads fence identity/scope, not the old preview revision.
        yield* reads.show(retained.sessionId);
        const messageId = yield* managedId;
        const { turn } = yield* boundary((signal) =>
          client.showTurn({ turnId: retained.turnId }, { messageId, signal }),
        );
        if (
          turn.id !== retained.turnId ||
          turn.sessionId !== retained.sessionId
        )
          return yield* Effect.fail(failure());
        yield* reads.show(retained.sessionId);
        return {
          phase: turn.state,
          ...(turn.state === "completed" ? { text: turn.responseText } : {}),
          ...("failureReason" in turn ? { reason: turn.failureReason } : {}),
        };
      }),
  };
};

export const makeDesktopManagedTurnAdapter = (
  invokeNative: DesktopTerminalInvoke,
  expected: Context,
  voice: VoiceContext,
  selection: { readonly revision: string; readonly sessionId: string },
  newId: Effect.Effect<string> = managedId,
) => {
  const snapshot = structuredClone(expected);
  const scope = structuredClone(voice);
  const selected = { ...selection };
  const client = createLocalNodeClient(
    makeDesktopTerminalTransport(invokeNative),
  );
  const reads = makeDesktopManagedSessionReads(invokeNative, snapshot);
  let generation = 0;
  let pending:
    | undefined
    | {
        messageId: string;
        parameters: PreviewParameters;
        preview: Preview;
        view: DesktopManagedTurnPending;
      };
  const fence = () =>
    Effect.gen(function* () {
      yield* Effect.try({
        catch: failure,
        try: () => voiceOrchestratorContextShowResultSchema.parse(scope),
      });
      if (
        scope.scope.workspaceId !== snapshot.context.workspaceId ||
        scope.scope.workspaceRevision !== snapshot.context.workspaceRevision ||
        scope.scope.contextRevision !== snapshot.context.contextRevision
      )
        return yield* Effect.fail(failure());
      const result = yield* reads.show(selected.sessionId);
      if (
        result.session.revision !== selected.revision ||
        result.session.state !== "idle"
      )
        return yield* Effect.fail(failure());
    });
  const prepare = (utterance: string, toolCallId: string) =>
    Effect.gen(function* () {
      const currentGeneration = ++generation;
      pending = undefined;
      yield* fence();
      const parameters: PreviewParameters = Object.freeze({
        expectedSessionRevision: selected.revision,
        projectId: snapshot.context.systemPromptInput.focus.projectId,
        scopeId: scope.scope.id,
        sessionId: selected.sessionId,
        systemPromptSha256: scope.systemPromptSha256,
        toolCallId,
        utterance,
      });
      const messageId = yield* newId;
      // Expiry and authority remain Node-owned; rejection never refreshes context.
      const preview = yield* boundary((signal) =>
        client.previewVoiceManagedTurn(parameters, { messageId, signal }),
      );
      yield* fence();
      if (
        currentGeneration !== generation ||
        preview.contextRevision !== snapshot.context.contextRevision ||
        preview.workspaceId !== snapshot.context.workspaceId ||
        preview.workspaceRevision !== snapshot.context.workspaceRevision
      )
        return yield* Effect.fail(failure());
      const view: DesktopManagedTurnPending = Object.freeze({
        commandId: preview.commandId,
        expiresAt: preview.expiresAt,
        sessionId: preview.sessionId,
        turnInput: preview.turnInput,
      });
      pending = { messageId: yield* newId, parameters, preview, view };
      return view;
    });
  return {
    confirm: (view: DesktopManagedTurnPending) =>
      Effect.gen(function* () {
        const currentGeneration = ++generation;
        const retained = pending;
        pending = undefined;
        if (retained?.view !== view) return yield* Effect.fail(failure());
        yield* fence();
        if (currentGeneration !== generation)
          return yield* Effect.fail(failure());
        const { messageId, parameters, preview } = retained;
        // Derive authority solely from the retained Node preview, never caller/model fields.
        return yield* boundary((signal) =>
          client.confirmVoiceManagedTurn(
            {
              ...parameters,
              confirmation: {
                action: "turn.send",
                commandId: preview.commandId,
                inputDigest: preview.inputDigest,
                proof: preview.proof,
                sessionId: preview.sessionId,
              },
            },
            { messageId, signal },
          ),
        );
      }),
    prepare: (utterance: string) =>
      Effect.flatMap(newId, (toolCallId) => prepare(utterance, toolCallId)),
    prepareVoice: (toolCallId: string, utterance: string) =>
      prepare(utterance, toolCallId),
    recover: (view: DesktopManagedTurnPending) =>
      Effect.gen(function* () {
        // Receipt recovery uses original identity, not expired voice authority.
        yield* reads.show(selected.sessionId);
        const messageId = yield* newId;
        const result = yield* boundary((signal) =>
          client.getReceipt(
            { commandId: view.commandId },
            { messageId, signal },
          ),
        );
        const sent = yield* Effect.try({
          catch: failure,
          try: () => turnSendResultSchema.parse(result.result),
        });
        if (
          [result.receipt, sent.receipt].some(
            (receipt) =>
              receipt.commandId !== view.commandId ||
              receipt.method !== "turn.send" ||
              receipt.actorId !== "actor_local_user" ||
              receipt.target.type !== "turn" ||
              receipt.target.id !== sent.turn.id ||
              receipt.receiptId !== sent.receipt.receiptId,
          )
        )
          return yield* Effect.fail(failure());
        if (
          sent.turn.sessionId !== selected.sessionId ||
          sent.turn.input.text !== view.turnInput ||
          sent.turn.sessionRevision !==
            (BigInt(selected.revision) + 1n).toString()
        )
          return yield* Effect.fail(failure());
        yield* reads.show(selected.sessionId);
        return { receiptId: sent.receipt.receiptId, turnId: sent.turn.id };
      }),
  };
};
