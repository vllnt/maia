/* eslint-disable max-lines-per-function -- One closure owns the revocable pending capability and generation fence. */
import type { VoiceOrchestratorContext } from "@maiaos/client-core/single-session";
import { Context, Effect } from "effect";

import type { ManagedSessionSnapshot } from "./managed-session-selection.ts";

export type ManagedTurnSummary = {
  readonly commandId: string;
  readonly expiresAt: string;
  readonly revision: string;
  readonly sessionId: string;
  readonly text: string;
};
export type ManagedTurnPrepared = {
  readonly confirm: () => Effect.Effect<
    { readonly receiptId: string; readonly turnId: string },
    unknown
  >;
  readonly recover?: () => Effect.Effect<
    { readonly receiptId: string; readonly turnId: string },
    unknown
  >;
  readonly summary: ManagedTurnSummary;
};
/** The caller supplies the original Node context and activation tool-call ID. */
export type ManagedTurnVoicePreparation = {
  readonly context: VoiceOrchestratorContext;
  readonly selection: ManagedSessionSnapshot;
  readonly toolCallId: string;
  readonly utterance: string;
};
export class ManagedTurnService extends Context.Service<
  ManagedTurnService,
  {
    readonly prepare: (
      selection: ManagedSessionSnapshot,
      text: string,
    ) => Effect.Effect<ManagedTurnPrepared, unknown>;
    readonly prepareVoice?: (
      input: ManagedTurnVoicePreparation,
    ) => Effect.Effect<ManagedTurnPrepared, unknown>;
    readonly show?: (submitted: {
      readonly sessionId: string;
      readonly turnId: string;
    }) => Effect.Effect<ManagedTurnResult, unknown>;
  }
>()("ManagedTurnService") {}
export type ManagedTurnResult = {
  readonly phase:
    | "completed"
    | "dispatching"
    | "failed"
    | "interrupted"
    | "outcome-unknown"
    | "queued"
    | "running";
  readonly reason?: string;
  readonly text?: string;
};
export type ManagedTurnState = {
  readonly receiptId?: string;
  readonly result?: ManagedTurnResult;
  readonly resultRead?: "loading" | "ready" | "unknown";
  readonly status:
    | "error"
    | "idle"
    | "previewing"
    | "queued"
    | "review"
    | "sending"
    | "uncertain";
  readonly submission?: {
    readonly receiptId?: string;
    readonly sessionId: string;
    readonly status: "queued" | "uncertain";
    readonly turnId?: string;
  };
  readonly summary?: ManagedTurnSummary;
  readonly text: string;
  readonly turnId?: string;
};

/** Pending capability never enters React state. Every edit/selection revokes it. */
export function makeManagedTurnController(
  publish: (state: ManagedTurnState) => void,
) {
  let active = true;
  let generation = 0;
  let selected: ManagedSessionSnapshot | undefined;
  let selectionGeneration = 0;
  let submittedSelectionGeneration = 0;
  let submittedPreparationOwner: number | undefined;
  let pending: ManagedTurnPrepared | undefined;
  let recovery: ManagedTurnPrepared["recover"];
  let state: ManagedTurnState = { status: "idle", text: "" };
  const emit = (next: ManagedTurnState) => {
    state = next;
    if (active) publish(next);
  };
  const invalidate = () => {
    generation++;
    pending = undefined;
  };
  return {
    cancel: () =>
      Effect.sync(() => {
        if (state.submission || state.status === "sending") return;
        invalidate();
        emit({ status: "idle", text: state.text });
      }),
    /** Capture once per voice activation, never through a latest-selection ref.
     * A changed selection permanently fences this route, including A-to-B-to-A.
     * The SDK owns cancellation; the controller owns publication and confirmation.
     */
    captureVoice: (context: VoiceOrchestratorContext) => {
      const target = selected;
      const selectionOwner = selectionGeneration;
      const originalContext = structuredClone(context);
      let activationActive = true;
      let preparationOwner: number | undefined;
      const isCurrent = () =>
        activationActive &&
        active &&
        selectionOwner === selectionGeneration &&
        target?.state === "idle";
      return {
        isCurrent,
        isPending: (summary: ManagedTurnSummary) =>
          isCurrent() &&
          pending?.summary === summary &&
          state.status === "review",
        readStatus: () =>
          Effect.gen(function* () {
            if (!isCurrent())
              return yield* Effect.fail("Managed voice route stale");
            const submitted = state.submission;
            if (
              preparationOwner === undefined ||
              submittedPreparationOwner !== preparationOwner ||
              submittedSelectionGeneration !== selectionOwner ||
              submitted?.sessionId !== target?.id
            )
              return { status: "no-managed-turn" as const };
            if (!submitted?.turnId || state.resultRead === "loading")
              return { status: "unknown" as const };
            const own = generation;
            const service = yield* ManagedTurnService;
            if (!service.show) return { status: "unknown" as const };
            emit({ ...state, resultRead: "loading" });
            const result = yield* service
              .show({
                sessionId: submitted.sessionId,
                turnId: submitted.turnId,
              })
              .pipe(Effect.result);
            if (!isCurrent() || own !== generation)
              return yield* Effect.fail("Managed voice route stale");
            if (result._tag === "Failure") {
              emit({ ...state, result: undefined, resultRead: "unknown" });
              return { status: "unknown" as const };
            }
            emit({ ...state, result: result.success, resultRead: "ready" });
            return {
              result: result.success,
              sessionId: submitted.sessionId,
              status: "ok" as const,
              turnId: submitted.turnId,
            };
          }),
        revoke: () => {
          activationActive = false;
          if (
            preparationOwner === generation &&
            (state.status === "previewing" || state.status === "review")
          ) {
            invalidate();
            emit({ status: "idle", text: state.text });
          }
        },
        voicePrepare: (toolCallId: string, utterance: string) =>
          Effect.gen(function* () {
            if (!isCurrent() || target === undefined || state.status !== "idle")
              return yield* Effect.fail("Managed voice selection unavailable");
            const service = yield* ManagedTurnService;
            if (service.prepareVoice === undefined)
              return yield* Effect.fail("Managed voice unavailable");
            const own = ++generation;
            preparationOwner = own;
            pending = undefined;
            emit({ status: "previewing", text: utterance });
            const result = yield* service
              .prepareVoice({
                context: originalContext,
                selection: target,
                toolCallId,
                utterance,
              })
              .pipe(Effect.result);
            if (!isCurrent() || own !== generation)
              return yield* Effect.fail("Managed voice selection changed");
            if (result._tag === "Failure") {
              emit({ status: "error", text: utterance });
              return yield* Effect.fail("Managed voice preview unavailable");
            }
            pending = result.success;
            emit({
              status: "review",
              summary: pending.summary,
              text: pending.summary.text,
            });
            return pending.summary;
          }).pipe(
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                if (
                  preparationOwner === generation &&
                  state.status === "previewing"
                ) {
                  invalidate();
                  emit({ status: "idle", text: state.text });
                }
              }),
            ),
          ),
      };
    },
    checkResult: () =>
      Effect.gen(function* () {
        const submitted = state.submission;
        if (
          active &&
          state.status === "uncertain" &&
          recovery &&
          submitted !== undefined &&
          submitted.sessionId === selected?.id &&
          submittedSelectionGeneration === selectionGeneration &&
          state.resultRead !== "loading"
        ) {
          const own = generation;
          emit({ ...state, resultRead: "loading" });
          const result = yield* recovery().pipe(Effect.result);
          if (!active || own !== generation) return;
          if (result._tag === "Failure") {
            emit({ ...state, resultRead: "unknown" });
            return;
          }
          recovery = undefined;
          emit({
            status: "queued",
            text: state.text,
            ...result.success,
            submission: {
              sessionId: submitted.sessionId,
              status: "queued",
              ...result.success,
            },
          });
          return;
        }
        if (
          !active ||
          !submitted?.turnId ||
          submitted.sessionId !== selected?.id ||
          state.resultRead === "loading"
        )
          return;
        const own = generation;
        const owner = selectionGeneration;
        const service = yield* ManagedTurnService;
        if (!service.show) return;
        emit({ ...state, resultRead: "loading" });
        const result = yield* service
          .show({ sessionId: submitted.sessionId, turnId: submitted.turnId })
          .pipe(Effect.result);
        if (!active || own !== generation || owner !== selectionGeneration)
          return;
        emit(
          result._tag === "Failure"
            ? { ...state, result: undefined, resultRead: "unknown" }
            : { ...state, result: result.success, resultRead: "ready" },
        );
      }),
    confirm: () =>
      Effect.gen(function* () {
        if (!active || !pending || state.status !== "review") return;
        const retained = pending;
        recovery = retained.recover;
        pending = undefined;
        submittedPreparationOwner = generation;
        const own = ++generation;
        const sessionId = retained.summary.sessionId;
        submittedSelectionGeneration = selectionGeneration;
        emit({
          ...state,
          status: "sending",
          submission: { sessionId, status: "uncertain" },
        });
        const result = yield* retained.confirm().pipe(Effect.result);
        if (!active || own !== generation) return;
        // A failed dispatch is conservatively unknown; never manufacture another command.
        emit(
          result._tag === "Failure"
            ? {
                status: "uncertain",
                submission: { sessionId, status: "uncertain" },
                text: state.text,
              }
            : {
                status: "queued",
                text: state.text,
                ...result.success,
                submission: { sessionId, status: "queued", ...result.success },
              },
        );
      }),
    dispose: () => {
      active = false;
      recovery = undefined;
      selectionGeneration++;
      invalidate();
    },
    edit: (text: string) =>
      Effect.sync(() => {
        if (state.submission || state.status === "sending") return;
        invalidate();
        emit({ status: "idle", text: text.slice(0, 8000) });
      }),
    newRequest: () =>
      Effect.sync(() => {
        if (
          !active ||
          selected?.state !== "idle" ||
          state.status === "sending" ||
          selectionGeneration === submittedSelectionGeneration
        )
          return;
        invalidate();
        recovery = undefined;
        emit({ status: "idle", text: "" });
      }),
    preview: () =>
      Effect.gen(function* () {
        if (
          !active ||
          selected?.state !== "idle" ||
          !state.text.trim() ||
          state.status !== "idle"
        )
          return;
        const own = ++generation;
        const target = selected;
        emit({ status: "previewing", text: state.text });
        const service = yield* ManagedTurnService;
        const result = yield* service
          .prepare(target, state.text)
          .pipe(Effect.result);
        if (!active || own !== generation) return;
        if (result._tag === "Failure") {
          emit({ status: "error", text: state.text });
          return;
        }
        pending = result.success;
        emit({ status: "review", summary: pending.summary, text: state.text });
      }),
    select: (selection?: ManagedSessionSnapshot) =>
      Effect.sync(() => {
        invalidate();
        selectionGeneration++;
        selected = selection === undefined ? undefined : { ...selection };
        emit(
          state.submission
            ? {
                ...state,
                result: undefined,
                resultRead: undefined,
                status: state.status === "sending" ? "uncertain" : state.status,
              }
            : { status: "idle", text: state.text },
        );
      }),
  };
}
