import { Effect, SchemaError } from "effect";

import { codexProbePolicy } from "./policy.js";
import {
  type CodexSessionBinding,
  codexSessionInitializeRecord,
  codexSessionPostInitializeRecords,
  CodexSessionProtocolFailure,
  type CodexSessionSandboxMode,
  codexThreadResumeRecord,
  codexThreadSetNameRecord,
  codexThreadStartRecord,
  parseSessionInitializeResponse,
  parseThreadStartResponse,
  requireSessionAccountReadResponse,
  requireThreadSetNameResponse,
} from "./session-protocol.js";
import {
  cleanupCodexOwnedProcess,
  type CodexJsonLineTransport,
  type CodexJsonRecordDisposition,
  type CodexOwnedProcess,
  CodexProbeFailure,
  type CodexTransportFailureReason,
  ProcessObserver,
} from "./transport.js";

export type CodexSessionActivationRequest =
  | {
      readonly kind: "resume";
      readonly runtimeSessionId: string;
      readonly runtimeThreadId: string;
    }
  | { readonly kind: "start" };

type CodexSessionActivationInput = {
  readonly maiaVersion: string;
  readonly request: CodexSessionActivationRequest;
  readonly sandboxMode?: CodexSessionSandboxMode;
  readonly sessionId: string;
  readonly workingDirectory: string;
};

export const decodeSessionProtocol = <TValue>(decode: () => TValue): TValue => {
  try {
    return decode();
  } catch (error) {
    if (
      error instanceof CodexSessionProtocolFailure ||
      SchemaError.isSchemaError(error)
    ) {
      throw new CodexProbeFailure("protocol_invalid");
    }
    throw error;
  }
};

class SessionActivationObserver {
  #binding: CodexSessionBinding | undefined;
  #executableVersion: string | undefined;
  #stage: "account" | "initialize" | "name" | "thread" = "initialize";

  constructor(
    private readonly input: {
      readonly maiaVersion: string;
      readonly observer: ProcessObserver<CodexSessionBinding>;
      readonly request: CodexSessionActivationRequest;
      readonly sandboxMode?: CodexSessionSandboxMode;
      readonly sessionId: string;
      readonly transport: CodexJsonLineTransport;
      readonly workingDirectory: string;
    },
  ) {}

  start(): void {
    this.write(codexSessionInitializeRecord(this.input.maiaVersion));
  }

  onRecord(value: unknown): CodexJsonRecordDisposition {
    if (typeof value !== "object" || value === null || !("id" in value)) {
      return "defer";
    }
    if (
      this.acceptInitialize(value) ||
      this.acceptAccount(value) ||
      this.acceptThread(value) ||
      this.acceptName(value)
    ) {
      return "consume";
    }
    if (value.id === 0 || value.id === 1 || value.id === 2 || value.id === 3) {
      throw new CodexProbeFailure("protocol_invalid");
    }
    return "defer";
  }

  private acceptInitialize(value: { readonly id: unknown }): boolean {
    if (this.#stage === "initialize" && value.id === 0) {
      const handshake = decodeSessionProtocol(() =>
        parseSessionInitializeResponse(value),
      );
      if (
        handshake.executableVersion !==
        codexProbePolicy.supportedExecutableVersion
      ) {
        throw new CodexProbeFailure("protocol_invalid");
      }
      this.#executableVersion = handshake.executableVersion;
      this.#stage = "account";
      codexSessionPostInitializeRecords.forEach((record) => {
        this.write(record);
      });
      return true;
    }
    return false;
  }

  private acceptAccount(value: { readonly id: unknown }): boolean {
    if (this.#stage === "account" && value.id === 1) {
      decodeSessionProtocol(() => {
        requireSessionAccountReadResponse(value);
      });
      this.#stage = "thread";
      this.write(
        this.input.request.kind === "resume"
          ? codexThreadResumeRecord(
              this.input.request.runtimeThreadId,
              this.input.sandboxMode,
            )
          : codexThreadStartRecord(
              this.input.workingDirectory,
              this.input.sandboxMode,
            ),
      );
      return true;
    }
    return false;
  }

  private acceptThread(value: { readonly id: unknown }): boolean {
    if (this.#stage === "thread" && value.id === 2) {
      if (this.#executableVersion === undefined) {
        throw new CodexProbeFailure("protocol_invalid");
      }
      const binding = {
        executableVersion: this.#executableVersion,
        ...decodeSessionProtocol(() => parseThreadStartResponse(value)),
      };
      if (
        this.input.request.kind === "resume" &&
        (binding.runtimeThreadId !== this.input.request.runtimeThreadId ||
          binding.runtimeSessionId !== this.input.request.runtimeSessionId)
      ) {
        throw new CodexProbeFailure("protocol_invalid");
      }
      this.finishThread(binding);
      return true;
    }
    return false;
  }

  private finishThread(binding: CodexSessionBinding): void {
    if (this.input.request.kind === "resume") {
      this.input.observer.finish(Effect.succeed(binding));
      return;
    }
    this.#binding = binding;
    this.#stage = "name";
    this.write(
      codexThreadSetNameRecord(binding.runtimeThreadId, this.input.sessionId),
    );
  }

  private acceptName(value: { readonly id: unknown }): boolean {
    if (this.#stage !== "name" || value.id !== 3) return false;
    decodeSessionProtocol(() => {
      requireThreadSetNameResponse(value);
    });
    if (this.#binding === undefined) {
      throw new CodexProbeFailure("protocol_invalid");
    }
    this.input.observer.finish(Effect.succeed(this.#binding));
    return true;
  }

  private write(record: string): void {
    this.input.transport.write(record);
  }
}

const noOperation = (): void => undefined;

const activationFailureReason = (
  reason: CodexTransportFailureReason,
): "handshake_failed" | "protocol_invalid" =>
  reason === "protocol_invalid" || reason === "output_limit_exceeded"
    ? "protocol_invalid"
    : "handshake_failed";

const registerActivationRoute = (
  owned: CodexOwnedProcess,
  observer: ProcessObserver<CodexSessionBinding>,
  activation: SessionActivationObserver,
) =>
  owned.transport.register({
    maximumBytes: codexProbePolicy.maximumOutputBytes,
    maximumChunks: codexProbePolicy.maximumOutputChunks,
    maximumRecords: codexProbePolicy.maximumOutputRecords,
    onFailure: (failure) => {
      observer.finish(
        failure.pipe(
          Effect.mapError(
            (transportFailure) =>
              new CodexProbeFailure(
                activationFailureReason(transportFailure.reason),
              ),
          ),
        ),
      );
    },
    onRecord: (value) => activation.onRecord(value),
    outputFailureReason: "protocol_invalid",
  });

const observeSessionActivation = (
  owned: CodexOwnedProcess,
  input: CodexSessionActivationInput,
): Effect.Effect<CodexSessionBinding, CodexProbeFailure> =>
  Effect.callback<CodexSessionBinding, CodexProbeFailure>((resume) => {
    let releaseRoute = noOperation;
    const observer = new ProcessObserver(resume, () => {
      releaseRoute();
    });
    const activation = new SessionActivationObserver({
      ...input,
      observer,
      transport: owned.transport,
    });
    const registration = registerActivationRoute(owned, observer, activation);
    releaseRoute = registration.release;
    if (observer.settled) releaseRoute();
    activation.start();
    return Effect.sync(releaseRoute).pipe(
      Effect.andThen(cleanupCodexOwnedProcess(owned)),
    );
  });

export const activateCodexSession = (
  owned: CodexOwnedProcess,
  input: CodexSessionActivationInput,
): Effect.Effect<CodexSessionBinding, CodexProbeFailure> =>
  observeSessionActivation(owned, input).pipe(
    Effect.timeoutOrElse({
      duration: codexProbePolicy.sessionActivationDeadline,
      orElse: () => Effect.fail(new CodexProbeFailure("handshake_failed")),
    }),
  );

export const awaitCodexSessionExit = (
  owned: CodexOwnedProcess,
): Effect.Effect<void> => owned.process.exit.pipe(Effect.asVoid, Effect.orDie);
