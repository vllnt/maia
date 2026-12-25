import { Effect } from "effect";

import {
  describeProcessExit,
  type ManagedProcessExit,
} from "../../../runtime/process/resource/contract/index.js";

import { codexProbePolicy } from "./policy.js";

export const noOperation = (): void => undefined;

export type CodexProbeFailureReason =
  "executable_not_found" | "handshake_failed" | "protocol_invalid";

export class CodexProbeFailure extends Error {
  constructor(readonly reason: CodexProbeFailureReason) {
    super(reason);
    this.name = "CodexProbeFailure";
  }
}

export type CodexTransportFailureReason =
  | "executable_not_found"
  | "input_limit_exceeded"
  | "output_limit_exceeded"
  | "protocol_invalid"
  | "runtime_exited";

export class CodexTransportFailure extends Error {
  /** How the app-server ended, in Maia's words, when it exited. */
  readonly exit: string | undefined;

  constructor(
    readonly reason: CodexTransportFailureReason,
    exit?: ManagedProcessExit,
    /** True when the record was invalid because the process ended in the middle of it. */
    readonly processEnded = false,
  ) {
    super(reason);
    this.name = "CodexTransportFailure";
    this.exit = exit === undefined ? exit : describeProcessExit(exit);
  }
}

export type CodexTransportFailureEffect = Effect.Effect<
  never,
  CodexTransportFailure
>;

export type CodexJsonRecordDisposition = "consume" | "defer";

export type CodexJsonRouteRegistration = {
  readonly release: () => void;
};

export type CodexJsonRecord = {
  readonly chunkIds: readonly number[];
  readonly rawBytes: number;
  readonly value: unknown;
};

export type CodexJsonRouteOptions = {
  readonly maximumBytes: number;
  readonly maximumChunks: number;
  readonly maximumRecords: number;
  readonly onFailure: (failure: CodexTransportFailureEffect) => void;
  readonly onRecord: (value: unknown) => CodexJsonRecordDisposition;
  readonly outputFailureReason: Extract<
    CodexTransportFailureReason,
    "output_limit_exceeded" | "protocol_invalid"
  >;
};

export type CodexTransportOutcome =
  | { readonly defect: unknown; readonly kind: "defect" }
  | { readonly failure: CodexTransportFailure; readonly kind: "failure" };

export const transportOutcomeEffect = (
  outcome: CodexTransportOutcome,
): CodexTransportFailureEffect =>
  outcome.kind === "failure"
    ? Effect.fail(outcome.failure)
    : Effect.die(outcome.defect);

export class CodexJsonRouteBudget {
  #bytes = 0;
  readonly #chunkIds = new Set<number>();
  #records = 0;

  constructor(private readonly options: CodexJsonRouteOptions) {}

  acceptRecord(record: CodexJsonRecord): boolean {
    this.#bytes += record.rawBytes;
    this.#records += 1;
    record.chunkIds.forEach((chunkId) => this.#chunkIds.add(chunkId));
    return this.withinBounds();
  }

  acceptStderr(chunkId: number, rawBytes: number): boolean {
    this.#bytes += rawBytes;
    this.#chunkIds.add(chunkId);
    return this.withinBounds();
  }

  acceptsPartial(rawBytes: number, chunkCount: number): boolean {
    return (
      this.#bytes + rawBytes <= this.options.maximumBytes &&
      this.#chunkIds.size + chunkCount <= this.options.maximumChunks
    );
  }

  private withinBounds(): boolean {
    return (
      this.#bytes <= this.options.maximumBytes &&
      this.#chunkIds.size <= this.options.maximumChunks &&
      this.#records <= this.options.maximumRecords
    );
  }
}

export type ActiveCodexJsonRoute = {
  readonly budget: CodexJsonRouteBudget;
  readonly options: CodexJsonRouteOptions;
  released: boolean;
};

export const idleRouteOptions: CodexJsonRouteOptions = {
  maximumBytes: codexProbePolicy.maximumIdleOutputBytes,
  maximumChunks: codexProbePolicy.maximumIdleOutputChunks,
  maximumRecords: codexProbePolicy.maximumIdleOutputRecords,
  onFailure: noOperation,
  onRecord: () => "defer",
  outputFailureReason: "output_limit_exceeded",
};
