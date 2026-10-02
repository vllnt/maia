import { useCallback } from "react";

import { Cause, DateTime, Effect, Exit } from "effect";

import {
  type LiveTerminalCloseResult,
  type LiveTerminalResizeResult,
  type LiveTerminalSession,
  type LiveTerminalSignalResult,
  type LiveTerminalWriteResult,
  MAX_TERMINAL_INPUT_SEQUENCE,
  type TerminalClientService,
} from "../client";
import { encodeTerminalBase64 } from "../output";
import {
  isTerminalRendererWriteChunkAllowed,
  isTerminalViewportAllowed,
} from "../renderer";

import {
  terminalCommandId,
  terminalControllerParameters,
  terminalErrorReason,
  type TerminalMutationAuthority,
  terminalMutationAuthority,
  terminalResultAcknowledged,
} from "./command";
import { projectTerminalOperatorError } from "./error-projection";
import type { TerminalSessionViewEvent } from "./machine";
import {
  fenceTerminalSession,
  markTerminalSessionStale,
  type TerminalSessionRecoveryReason,
} from "./recovery";
import {
  isCurrentTerminalGeneration,
  releaseTerminalMutationReservation,
  reserveTerminalMutation,
  serializeTerminalMutation,
  type TerminalSessionResourceRef,
  type TerminalSessionResources,
  type TerminalViewport,
  updateTerminalMutationRevision,
} from "./resources";
import type { RunTerminalEffect } from "./use-connection";

type TerminalMutationResult =
  | LiveTerminalCloseResult
  | LiveTerminalResizeResult
  | LiveTerminalSignalResult
  | LiveTerminalWriteResult;

type MutationOutcome =
  | { readonly detail: string; readonly state: "fenced" }
  | { readonly state: "acknowledged"; readonly terminal: LiveTerminalSession }
  | { readonly state: "outcome_unknown" }
  | { readonly state: "stale" };

type MutationInput = {
  readonly onRecoveryRequired: (reason: TerminalSessionRecoveryReason) => void;
  readonly resources: TerminalSessionResourceRef;
  readonly run: RunTerminalEffect;
  readonly send: (event: TerminalSessionViewEvent) => void;
  readonly service: TerminalClientService;
  readonly setDetail: (detail: string) => void;
};

type MutationSession = {
  readonly generation: number;
  readonly signal: AbortSignal;
};
type MutationMessages = {
  readonly acknowledged?: string;
  readonly unknown: string;
};

const currentMutationSession = (
  input: MutationInput,
): MutationSession | undefined => {
  const { abort, generation } = input.resources.current;
  return abort === undefined ? undefined : { generation, signal: abort.signal };
};

const commitMutationResult = (
  resources: TerminalSessionResources,
  current: MutationSession,
  result: TerminalMutationResult,
): MutationOutcome => {
  if (
    !isCurrentTerminalGeneration(resources, current.generation, current.signal)
  ) {
    return { state: "stale" };
  }
  if (!terminalResultAcknowledged(result) || !("terminal" in result)) {
    return { state: "outcome_unknown" };
  }
  updateTerminalMutationRevision(resources, result.terminal);
  return { state: "acknowledged", terminal: result.terminal };
};

const applyMutationOutcome = (
  input: MutationInput,
  outcome: MutationOutcome,
  messages: MutationMessages,
): void => {
  if (outcome.state === "stale") return;
  if (outcome.state === "fenced") {
    markTerminalSessionStale(input, outcome.detail);
    return;
  }
  if (outcome.state === "outcome_unknown") {
    fenceTerminalSession(input, "mutation-outcome-unknown", messages.unknown);
    return;
  }
  if (outcome.terminal.state === "exited") input.send({ type: "exit" });
  if (messages.acknowledged !== undefined) {
    input.setDetail(messages.acknowledged);
  }
};

const mutationIsStale = (
  resources: TerminalSessionResources,
  current: MutationSession,
): boolean =>
  !isCurrentTerminalGeneration(resources, current.generation, current.signal);

const handleMutationFailure = (
  input: MutationInput,
  current: MutationSession,
  error: unknown,
): void => {
  if (
    !isCurrentTerminalGeneration(
      input.resources.current,
      current.generation,
      current.signal,
    )
  )
    return;
  const detail = projectTerminalOperatorError(error, "mutation");
  if (terminalErrorReason(error) === "outcome_unknown") {
    fenceTerminalSession(input, "mutation-outcome-unknown", detail);
  } else {
    markTerminalSessionStale(input, detail);
  }
};

type ReservedMutation = {
  readonly effect: Effect.Effect<MutationOutcome, unknown>;
  readonly onOutcome: (outcome: MutationOutcome) => void;
};

/** Runs a reserved mutation; `onOutcome` sees it unless it failed. */
const runReservedMutation = (
  input: MutationInput,
  current: MutationSession,
  { effect, onOutcome }: ReservedMutation,
): void => {
  if (!reserveTerminalMutation(input.resources.current)) {
    fenceTerminalSession(
      input,
      "mutation-outcome-unknown",
      "The bounded terminal mutation queue saturated; input is fenced.",
    );
    return;
  }
  input.run(effect, {
    onExit: (exit) => {
      try {
        if (Exit.isFailure(exit))
          handleMutationFailure(input, current, Cause.squash(exit.cause));
      } finally {
        releaseTerminalMutationReservation(input.resources.current);
      }
      if (Exit.isSuccess(exit)) onOutcome(exit.value);
    },
    signal: current.signal,
  });
};

type WriteContext = {
  readonly authority: TerminalMutationAuthority;
  readonly bytes: Uint8Array;
  readonly current: MutationSession;
  readonly resources: TerminalSessionResources;
  readonly service: TerminalClientService;
};

// Keep this WebKit renderer admission Effect-owned without Effect.fn's traced
// parent-span wrapper, which Expo Metro miscompiles.
const admitTerminalWrite = Effect.fnUntraced(function* (
  resources: TerminalSessionResources,
) {
  const authority = terminalMutationAuthority(resources);
  const now = yield* DateTime.now;
  if (
    authority === undefined ||
    Date.parse(authority.lease.expiresAt) <= DateTime.toEpochMillis(now)
  ) {
    return {
      detail:
        "Input is fenced because the controller lease is stale or absent.",
      state: "fenced",
    } as const;
  }
  if (resources.inputSequence >= MAX_TERMINAL_INPUT_SEQUENCE) {
    return {
      detail: "The terminal input sequence bound was reached; input is fenced.",
      state: "fenced",
    } as const;
  }
  return authority;
});

const writeRequest = (context: WriteContext) => {
  const { authority, bytes, current, resources, service } = context;
  resources.inputSequence += 1;
  const inputSequence = resources.inputSequence;
  return Effect.all([
    terminalCommandId("input"),
    terminalCommandId("input_id"),
  ]).pipe(
    Effect.flatMap(([commandId, inputId]) =>
      service.write({
        bytesBase64: encodeTerminalBase64(bytes),
        commandId,
        controller: terminalControllerParameters(authority.lease),
        expectedTerminalRevision: authority.revision,
        inputId,
        inputSequence,
        terminalId: authority.session.id,
      }),
    ),
    Effect.map((result) => commitMutationResult(resources, current, result)),
  );
};

const writeMutation = (
  input: MutationInput,
  current: MutationSession,
  bytes: Uint8Array,
) =>
  serializeTerminalMutation(input.resources.current, () => {
    const resources = input.resources.current;
    if (mutationIsStale(resources, current)) {
      return Effect.succeed<MutationOutcome>({ state: "stale" });
    }
    return admitTerminalWrite(resources).pipe(
      Effect.flatMap((admission) =>
        "state" in admission
          ? Effect.succeed(admission)
          : writeRequest({
              authority: admission,
              bytes,
              current,
              resources,
              service: input.service,
            }),
      ),
    );
  });

const writeTerminal = (input: MutationInput, text: string): void => {
  const bytes = new TextEncoder().encode(text);
  if (!isTerminalRendererWriteChunkAllowed(bytes)) {
    input.setDetail(
      "Terminal input exceeded its byte bound and was not dispatched.",
    );
    return;
  }
  const current = currentMutationSession(input);
  if (current === undefined) return;
  runReservedMutation(input, current, {
    effect: writeMutation(input, current, bytes),
    onOutcome: (outcome) => {
      applyMutationOutcome(input, outcome, {
        unknown: "Input outcome is unknown; the bytes will not be replayed.",
      });
    },
  });
};

const sessionMutation = (
  input: MutationInput,
  current: MutationSession,
  operation: "close" | "signal",
) =>
  serializeTerminalMutation(input.resources.current, () => {
    const resources = input.resources.current;
    if (mutationIsStale(resources, current)) {
      return Effect.succeed<MutationOutcome>({ state: "stale" });
    }
    const authority = terminalMutationAuthority(resources);
    if (authority === undefined) {
      return Effect.succeed<MutationOutcome>({
        detail: "A current controller lease is required for this operation.",
        state: "fenced",
      });
    }
    return sessionMutationRequest(authority, operation, input.service).pipe(
      Effect.map((result) => commitMutationResult(resources, current, result)),
    );
  });

const sessionMutationRequest = (
  authority: TerminalMutationAuthority,
  operation: "close" | "signal",
  service: TerminalClientService,
): Effect.Effect<LiveTerminalCloseResult | LiveTerminalSignalResult, unknown> =>
  Effect.flatMap(
    terminalCommandId(operation),
    (
      commandId,
    ): Effect.Effect<
      LiveTerminalCloseResult | LiveTerminalSignalResult,
      unknown
    > => {
      const fence = {
        commandId,
        controller: terminalControllerParameters(authority.lease),
        expectedTerminalRevision: authority.revision,
        terminalId: authority.session.id,
      };
      return operation === "close"
        ? service.close(fence)
        : service.signal({ ...fence, signal: "interrupt" });
    },
  );

const runSessionMutation = (
  input: MutationInput,
  operation: "close" | "signal",
): void => {
  const current = currentMutationSession(input);
  if (current === undefined) {
    input.setDetail(
      "A current controller lease is required for this operation.",
    );
    return;
  }
  runReservedMutation(input, current, {
    effect: sessionMutation(input, current, operation),
    onOutcome: (outcome) => {
      applyMutationOutcome(input, outcome, {
        acknowledged:
          operation === "close"
            ? "Node-owned terminal close was acknowledged."
            : "Interrupt signal was acknowledged by the terminal host.",
        unknown: `${operation} outcome is unknown; it will not be replayed.`,
      });
    },
  });
};

const resizeMutation = (
  input: MutationInput,
  current: MutationSession,
  viewport: TerminalViewport,
) =>
  serializeTerminalMutation(input.resources.current, () => {
    const resources = input.resources.current;
    if (mutationIsStale(resources, current)) {
      return Effect.succeed<MutationOutcome>({ state: "stale" });
    }
    const authority = terminalMutationAuthority(resources);
    if (authority === undefined) {
      return Effect.succeed<MutationOutcome>({
        detail: "A current controller lease is required for resize.",
        state: "fenced",
      });
    }
    return resizeMutationRequest(authority, viewport, input.service).pipe(
      Effect.map((result) => commitMutationResult(resources, current, result)),
    );
  });

const resizeMutationRequest = (
  authority: TerminalMutationAuthority,
  viewport: TerminalViewport,
  service: TerminalClientService,
) =>
  Effect.flatMap(terminalCommandId("resize"), (commandId) =>
    service.resize({
      columns: viewport.columns,
      commandId,
      controller: terminalControllerParameters(authority.lease),
      expectedTerminalRevision: authority.revision,
      rows: viewport.rows,
      terminalId: authority.session.id,
    }),
  );

const resizeDrain = (input: MutationInput, current: MutationSession) => {
  let draining = true;
  return Effect.whileLoop({
    body: () => {
      const viewport = input.resources.current.resizePending;
      input.resources.current.resizePending = undefined;
      return viewport === undefined
        ? Effect.succeed<MutationOutcome>({ state: "stale" })
        : resizeMutation(input, current, viewport);
    },
    step: (outcome) => {
      applyMutationOutcome(input, outcome, {
        unknown: "Resize outcome is unknown; further input is fenced.",
      });
      draining =
        outcome.state === "acknowledged" &&
        input.resources.current.resizePending !== undefined;
    },
    while: () => draining,
  });
};

const finishResizeDrain = (
  input: MutationInput,
  current: MutationSession,
): void => {
  const resources = input.resources.current;
  if (mutationIsStale(resources, current)) return;
  resources.resizeRunning = false;
  if (resources.resizePending !== undefined) {
    resources.resizeRunning = true;
    drainResize(input, current);
  }
};

const drainResize = (input: MutationInput, current: MutationSession): void => {
  input.run(resizeDrain(input, current), {
    onExit: (exit) => {
      try {
        if (Exit.isFailure(exit))
          handleMutationFailure(input, current, Cause.squash(exit.cause));
      } finally {
        finishResizeDrain(input, current);
      }
    },
    signal: current.signal,
  });
};

const queueResize = (
  input: MutationInput,
  viewport: TerminalViewport,
): void => {
  if (!isTerminalViewportAllowed(viewport)) {
    input.setDetail(
      "The terminal resize exceeded its viewport bound and was not dispatched.",
    );
    return;
  }
  input.resources.current.resizePending = viewport;
  if (input.resources.current.resizeRunning) return;
  const current = currentMutationSession(input);
  if (current === undefined) return;
  input.resources.current.resizeRunning = true;
  drainResize(input, current);
};

export function useTerminalSessionMutations(input: MutationInput) {
  const close = useCallback(() => {
    runSessionMutation(input, "close");
  }, [input]);
  const interrupt = useCallback(() => {
    runSessionMutation(input, "signal");
  }, [input]);
  const resize = useCallback(
    (viewport: TerminalViewport) => {
      queueResize(input, viewport);
    },
    [input],
  );
  const write = useCallback(
    (text: string) => {
      writeTerminal(input, text);
    },
    [input],
  );
  return { close, interrupt, resize, write };
}
