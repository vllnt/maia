import type { TurnInput, TurnTokenUsage } from "@maiaos/protocol";
import { MAX_TURN_RESPONSE_BYTES } from "@maiaos/protocol";
import { Effect } from "effect";

import { codexProbePolicy } from "../policy.js";
import {
  CODEX_ADAPTER_BOUNDS,
  CODEX_TURN_INTERRUPT_REQUEST_ID,
  type CodexAdapterDiscriminator,
  type CodexAdapterMethod,
  codexApprovalDeclineRecord,
  codexPermissionDeclineRecord,
  type CodexSessionBinding,
  CodexSessionProtocolFailure,
  type CodexTurnCompletion,
  codexTurnInterruptRecord,
  type CodexTurnProtocolRecord,
  codexTurnStartRecord,
  parseCodexTurnRecord,
  parseCodexTurnStartResponse,
  requireTurnInterruptResponse,
} from "../session-protocol.js";
import {
  cleanupCodexOwnedProcess,
  type CodexOwnedProcess,
  CodexTransportFailure,
  type CodexTransportFailureEffect,
} from "../transport.js";

import { annotateCodexAdapterDiscriminator } from "./observability.js";

const utf8 = new TextEncoder();
const maximumPrestartRecords = 32;
const maximumPrestartBytes = 65_536;

const encodedRecordBytes = (value: unknown): number => {
  try {
    return utf8.encode(JSON.stringify(value)).byteLength;
  } catch {
    return maximumPrestartBytes + 1;
  }
};

const methodFromValue = (value: unknown): CodexAdapterMethod => {
  if (typeof value !== "object" || value === null) return "unknown";
  const record = value as { readonly id?: unknown; readonly method?: unknown };
  if (typeof record.method !== "string") {
    if (record.id === 4) return "turn.start";
    if (record.id === CODEX_TURN_INTERRUPT_REQUEST_ID) return "turn.interrupt";
    return "unknown";
  }
  switch (record.method) {
    case "item/completed":
      return "item.completed";
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval":
    case "item/permissions/requestApproval":
    case "applyPatchApproval":
    case "execCommandApproval":
      return "approval";
    case "thread/tokenUsage/updated":
      return "token.usage";
    case "turn/completed":
      return "turn.completed";
    case "turn/started":
      return "turn.started";
    default:
      return "unknown";
  }
};

const discriminateAdapterFailure = (
  error: unknown,
  value: unknown,
): CodexAdapterDiscriminator => {
  if (error instanceof CodexSessionProtocolFailure && error.discriminator) {
    return error.discriminator;
  }
  return {
    issueCode: "type",
    method: methodFromValue(value),
    stage:
      methodFromValue(value) === "turn.start" ||
      methodFromValue(value) === "turn.interrupt"
        ? "decode_turn"
        : "decode_notification",
  };
};

const turnFailureReasonFromTransport = (
  reason: CodexTransportFailure["reason"],
): Extract<
  CodexTurnFailureReason,
  "output_limit_exceeded" | "protocol_invalid" | "runtime_exited"
> => {
  if (reason === "output_limit_exceeded") return "output_limit_exceeded";
  if (reason === "protocol_invalid") return "protocol_invalid";
  return "runtime_exited";
};

export type CodexTurnFailureReason =
  | "approval_required"
  | "output_limit_exceeded"
  | "protocol_invalid"
  | "runtime_exited"
  | "turn_deadline_exceeded";

export class CodexTurnFailure extends Error {
  constructor(
    readonly reason: CodexTurnFailureReason,
    readonly discriminator?: CodexAdapterDiscriminator,
  ) {
    super(reason);
    this.name = "CodexTurnFailure";
  }
}

class CodexAdapterProtocolFailure extends CodexTransportFailure {
  constructor(readonly discriminator: CodexAdapterDiscriminator) {
    super("protocol_invalid");
    this.name = "CodexAdapterProtocolFailure";
  }
}

export type CodexTurnInterruptAcknowledgement = {
  readonly acknowledged: true;
};

export type CodexRunningTurn = {
  readonly completion: Effect.Effect<CodexTurnCompletion, CodexTurnFailure>;
  readonly interrupt: Effect.Effect<
    CodexTurnInterruptAcknowledgement,
    CodexTurnFailure
  >;
  readonly runtimeTurnId: string;
};

const isTurnInterruptResponse = (value: unknown): boolean => {
  if (typeof value !== "object" || value === null) return false;
  const record = value as { readonly id?: unknown; readonly method?: unknown };
  return (
    record.id === CODEX_TURN_INTERRUPT_REQUEST_ID &&
    typeof record.method !== "string"
  );
};

type Resume<TValue> = (effect: Effect.Effect<TValue, CodexTurnFailure>) => void;

class CodexTurnObserver {
  #completionOutcome:
    Effect.Effect<CodexTurnCompletion, CodexTurnFailure> | undefined;
  #completionResume: Resume<CodexTurnCompletion> | undefined;
  readonly #messages: {
    readonly phase: "commentary" | "final_answer" | null;
    readonly text: string;
  }[] = [];
  #messageBytes = 0;
  #approvalDenied = false;
  readonly #pendingValues: unknown[] = [];
  #pendingBytes = 0;
  #interruptOutcome:
    | Effect.Effect<CodexTurnInterruptAcknowledgement, CodexTurnFailure>
    | undefined;
  #interruptResume: Resume<CodexTurnInterruptAcknowledgement> | undefined;
  #interruptWritten = false;
  #releaseRoute = (): void => undefined;
  #runtimeTurnId: string | undefined;
  #settled = false;
  #startResume: Resume<CodexRunningTurn> | undefined;
  #tokenUsage: TurnTokenUsage | undefined;

  constructor(
    private readonly owned: CodexOwnedProcess,
    private readonly binding: CodexSessionBinding,
    private readonly input: TurnInput,
  ) {}

  readonly completion = Effect.callback<CodexTurnCompletion, CodexTurnFailure>(
    (resume) => {
      if (this.#completionOutcome !== undefined) {
        resume(this.#completionOutcome);
        return;
      }
      this.#completionResume = resume;
      return Effect.sync(() => {
        this.cleanup();
      }).pipe(Effect.andThen(cleanupCodexOwnedProcess(this.owned)));
    },
  ).pipe(
    Effect.timeoutOrElse({
      duration: codexProbePolicy.turnCompletionDeadline,
      orElse: () => Effect.fail(new CodexTurnFailure("turn_deadline_exceeded")),
    }),
  );

  readonly start = Effect.callback<CodexRunningTurn, CodexTurnFailure>(
    (resume) => {
      this.#startResume = resume;
      this.register();
      this.write(
        codexTurnStartRecord(this.binding.runtimeThreadId, this.input),
      );
      return Effect.sync(() => {
        this.cleanup();
      }).pipe(Effect.andThen(cleanupCodexOwnedProcess(this.owned)));
    },
  ).pipe(
    Effect.timeoutOrElse({
      duration: codexProbePolicy.turnStartDeadline,
      orElse: () => Effect.fail(new CodexTurnFailure("turn_deadline_exceeded")),
    }),
  );

  readonly interrupt = Effect.callback<
    CodexTurnInterruptAcknowledgement,
    CodexTurnFailure
  >((resume) => this.beginInterrupt(resume)).pipe(
    Effect.timeoutOrElse({
      duration: codexProbePolicy.turnStartDeadline,
      orElse: () => Effect.fail(new CodexTurnFailure("turn_deadline_exceeded")),
    }),
  );

  private readonly acceptTransportRecord = (value: unknown): "consume" => {
    try {
      this.onValue(value);
    } catch (error) {
      if (error instanceof CodexTransportFailure) throw error;
      this.failProtocol(discriminateAdapterFailure(error, value));
    }
    return "consume";
  };

  private cleanup(): void {
    this.#releaseRoute();
  }

  private finishCompletion(
    outcome: Effect.Effect<CodexTurnCompletion, CodexTurnFailure>,
  ): void {
    if (this.#settled) return;
    this.#settled = true;
    this.cleanup();
    this.#completionOutcome = outcome;
    this.#completionResume?.(outcome);
    this.releasePendingInterrupt();
  }

  private onValue(value: unknown): void {
    if (this.#runtimeTurnId === undefined) {
      if (
        typeof value === "object" &&
        value !== null &&
        "id" in value &&
        value.id === 4
      ) {
        this.#runtimeTurnId = parseCodexTurnStartResponse(value);
        this.#startResume?.(
          Effect.succeed({
            completion: this.completion,
            interrupt: this.interrupt,
            runtimeTurnId: this.#runtimeTurnId,
          }),
        );
        this.#pendingBytes = 0;
        this.#pendingValues.splice(0).forEach((pending) => {
          this.onRecord(pending);
        });
        return;
      }
      this.bufferPrestartValue(value);
      return;
    }
    this.onRecord(value);
  }

  private bufferPrestartValue(value: unknown): void {
    const encodedBytes = encodedRecordBytes(value);
    if (
      this.#pendingValues.length >= maximumPrestartRecords ||
      this.#pendingBytes + encodedBytes > maximumPrestartBytes
    ) {
      throw new CodexSessionProtocolFailure(
        "The Codex pre-start record buffer exceeded its bound.",
        {
          issueCode: "bound",
          method: "prestart",
          stage: "prestart_bound",
        },
      );
    }
    this.#pendingBytes += encodedBytes;
    this.#pendingValues.push(value);
  }

  private beginInterrupt(
    resume: Resume<CodexTurnInterruptAcknowledgement>,
  ): Effect.Effect<void> | undefined {
    if (this.#interruptOutcome !== undefined) {
      resume(this.#interruptOutcome);
      return;
    }
    if (this.#settled || this.#runtimeTurnId === undefined) {
      resume(this.unavailableInterrupt());
      return;
    }
    this.#interruptResume = resume;
    this.writeInterruptOnce(this.#runtimeTurnId);
    return Effect.sync(() => {
      if (this.#interruptResume === resume) {
        this.#interruptResume = undefined;
      }
    });
  }

  private unavailableInterrupt() {
    return Effect.fail(
      new CodexTurnFailure("protocol_invalid", {
        issueCode: "identity",
        method: "turn.interrupt",
        stage: "identity",
      }),
    );
  }

  private writeInterruptOnce(runtimeTurnId: string): void {
    if (this.#interruptWritten) return;
    this.#interruptWritten = true;
    this.write(
      codexTurnInterruptRecord({
        threadId: this.binding.runtimeThreadId,
        turnId: runtimeTurnId,
      }),
    );
  }

  private failProtocol(discriminator: CodexAdapterDiscriminator): never {
    throw new CodexAdapterProtocolFailure(discriminator);
  }

  private acknowledgeInterrupt(value: unknown): void {
    try {
      requireTurnInterruptResponse(value);
    } catch (error) {
      const discriminator = discriminateAdapterFailure(error, value);
      const outcome = Effect.fail(
        new CodexTurnFailure("protocol_invalid", discriminator),
      );
      this.#interruptOutcome = outcome;
      this.#interruptResume?.(outcome);
      throw error;
    }
    const outcome = Effect.succeed({ acknowledged: true as const });
    this.#interruptOutcome = outcome;
    this.#interruptResume?.(outcome);
  }

  private releasePendingInterrupt(): void {
    if (this.#interruptOutcome !== undefined) return;
    const outcome = this.unavailableInterrupt();
    this.#interruptOutcome = outcome;
    this.#interruptResume?.(outcome);
  }

  private onRecord(value: unknown): void {
    if (this.#runtimeTurnId === undefined) return;
    if (this.#interruptWritten && isTurnInterruptResponse(value)) {
      this.acknowledgeInterrupt(value);
      return;
    }
    const record = parseCodexTurnRecord(value, {
      runtimeThreadId: this.binding.runtimeThreadId,
      runtimeTurnId: this.#runtimeTurnId,
    });
    switch (record?.kind) {
      case "agentMessage":
        this.acceptAgentMessage(record);
        return;
      case "approval":
        this.declineApproval(record);
        return;
      case "completed":
        this.finishTurn(record);
        return;
      case "tokenUsage":
        this.#tokenUsage = record.tokenUsage;
        return;
      case "started":
      case undefined:
        return;
    }
  }

  private acceptAgentMessage(
    record: Extract<CodexTurnProtocolRecord, { readonly kind: "agentMessage" }>,
  ): void {
    const encodedBytes = utf8.encode(record.text).byteLength;
    if (
      this.#messages.length >= CODEX_ADAPTER_BOUNDS.accumulatedMessages ||
      this.#messageBytes + encodedBytes >
        CODEX_ADAPTER_BOUNDS.accumulatedMessageBytes
    ) {
      throw new CodexSessionProtocolFailure(
        "The Codex turn message buffer exceeded its bound.",
        {
          issueCode: "bound",
          method: "item.completed",
          stage: "message_bound",
        },
      );
    }
    this.#messageBytes += encodedBytes;
    this.#messages.push({ phase: record.phase, text: record.text });
  }

  private declineApproval(
    record: Extract<CodexTurnProtocolRecord, { readonly kind: "approval" }>,
  ): void {
    this.write(
      record.method === "item/permissions/requestApproval"
        ? codexPermissionDeclineRecord(record.requestId)
        : codexApprovalDeclineRecord(record.requestId),
    );
    this.#approvalDenied = true;
  }

  private finishTurn(
    record: Extract<CodexTurnProtocolRecord, { readonly kind: "completed" }>,
  ): void {
    if (this.#approvalDenied) {
      this.finishCompletion(
        Effect.fail(new CodexTurnFailure("approval_required")),
      );
      return;
    }
    if (record.turn.status !== "completed") {
      this.finishNonCompletedTurn(record.turn.status);
      return;
    }
    const responseText = this.finalResponseText(record.messages);
    if (utf8.encode(responseText).byteLength > MAX_TURN_RESPONSE_BYTES) {
      this.finishCompletion(
        Effect.fail(new CodexTurnFailure("output_limit_exceeded")),
      );
      return;
    }
    this.finishCompletion(
      Effect.succeed({
        responseText,
        state: "completed",
        ...(this.#tokenUsage === undefined
          ? {}
          : { tokenUsage: this.#tokenUsage }),
      }),
    );
  }

  private finalResponseText(
    messages: Extract<
      CodexTurnProtocolRecord,
      { readonly kind: "completed" }
    >["messages"],
  ): string {
    const response =
      messages.findLast(({ phase }) => phase === "final_answer") ??
      this.#messages.findLast(({ phase }) => phase === "final_answer") ??
      messages.at(-1) ??
      this.#messages.at(-1);
    return response?.text ?? "";
  }

  private finishNonCompletedTurn(status: string): void {
    this.finishCompletion(
      Effect.succeed({
        state: status === "interrupted" ? "interrupted" : "failed",
      }),
    );
  }

  private register(): void {
    const registration = this.owned.transport.register({
      maximumBytes: codexProbePolicy.maximumTurnOutputBytes,
      maximumChunks: codexProbePolicy.maximumTurnOutputChunks,
      maximumRecords: codexProbePolicy.maximumTurnOutputRecords,
      onFailure: (failure) => {
        this.failTransport(failure);
      },
      onRecord: this.acceptTransportRecord,
      outputFailureReason: "output_limit_exceeded",
    });
    this.#releaseRoute = registration.release;
    if (this.#settled) this.cleanup();
  }

  private write(record: string): void {
    this.owned.transport.write(record);
  }

  private failTransport(failure: CodexTransportFailureEffect): void {
    const outcome = failure.pipe(
      Effect.mapError((transportFailure) => {
        const discriminator =
          transportFailure instanceof CodexAdapterProtocolFailure
            ? transportFailure.discriminator
            : undefined;
        return new CodexTurnFailure(
          turnFailureReasonFromTransport(transportFailure.reason),
          discriminator,
        );
      }),
      Effect.tapError((turnFailure) =>
        turnFailure.discriminator === undefined
          ? Effect.void
          : annotateCodexAdapterDiscriminator(turnFailure.discriminator),
      ),
    );
    if (this.#runtimeTurnId === undefined) {
      if (this.#settled) return;
      this.#settled = true;
      this.cleanup();
      this.#startResume?.(outcome);
      return;
    }
    this.finishCompletion(outcome);
  }
}

export const startCodexTurn = (
  owned: CodexOwnedProcess,
  binding: CodexSessionBinding,
  input: TurnInput,
): Effect.Effect<CodexRunningTurn, CodexTurnFailure> =>
  new CodexTurnObserver(owned, binding, input).start;

export const interruptCodexTurn = Effect.fn("CodexTurn.interrupt")(function* (
  running: CodexRunningTurn,
): Effect.fn.Return<CodexTurnInterruptAcknowledgement, CodexTurnFailure> {
  return yield* running.interrupt;
});
