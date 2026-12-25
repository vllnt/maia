import { Effect } from "effect";

import type { ManagedProcessExit } from "../../../runtime/process/resource/contract/index.js";

import {
  type ActiveCodexJsonRoute,
  type CodexJsonRecord,
  type CodexJsonRecordDisposition,
  CodexJsonRouteBudget,
  type CodexJsonRouteOptions,
  type CodexJsonRouteRegistration,
  CodexProbeFailure,
  CodexTransportFailure,
  type CodexTransportFailureEffect,
  type CodexTransportFailureReason,
  type CodexTransportOutcome,
  idleRouteOptions,
  transportOutcomeEffect,
} from "./json-route.js";

const newlineByte = 10;

/**
 * Owns App Server stdout for the full child-process scope. Parsed values move
 * through one synchronous route at a time; values produced without a route are
 * retained in a hard-bounded idle queue for the next phase.
 */
export class CodexJsonLineTransport {
  #active: ActiveCodexJsonRoute | undefined;
  #chunkId = 0;
  #idleBudget = new CodexJsonRouteBudget(idleRouteOptions);
  readonly #idleRecords: CodexJsonRecord[] = [];
  #outcome: CodexTransportOutcome | undefined;
  readonly #pendingChunkIds = new Set<number>();
  readonly #pendingParts: Buffer[] = [];
  #pendingRawBytes = 0;
  #released = false;
  readonly #waiters = new Set<(effect: CodexTransportFailureEffect) => void>();

  constructor(private readonly offerInput: (bytes: Uint8Array) => boolean) {}

  acceptRuntimeExit(exit?: ManagedProcessExit): void {
    if (!this.finalizePending(exit)) return;
    this.fail(new CodexTransportFailure("runtime_exited", exit));
  }

  acceptRuntimeFailure(): boolean {
    if (this.#outcome !== undefined) return false;
    this.fail(new CodexTransportFailure("runtime_exited"));
    return true;
  }

  acceptStderr(bytes: Uint8Array): void {
    if (this.#outcome !== undefined) return;
    const chunkId = (this.#chunkId += 1);
    const route = this.#active;
    const accepted =
      route === undefined
        ? this.#idleBudget.acceptStderr(chunkId, bytes.byteLength)
        : route.budget.acceptStderr(chunkId, bytes.byteLength);
    if (!accepted) {
      this.fail(
        new CodexTransportFailure(
          route?.options.outputFailureReason ??
            idleRouteOptions.outputFailureReason,
        ),
      );
    }
  }

  acceptStdout(bytes: Uint8Array): void {
    if (this.#outcome !== undefined) return;
    const chunkId = (this.#chunkId += 1);
    this.consumeStdoutChunk(Buffer.from(bytes), chunkId, 0);
  }

  failure(): Effect.Effect<never, CodexTransportFailure> {
    return Effect.callback<never, CodexTransportFailure>((resume) => {
      if (this.#outcome !== undefined) {
        resume(transportOutcomeEffect(this.#outcome));
        return;
      }
      this.#waiters.add(resume);
      return Effect.sync(() => {
        this.#waiters.delete(resume);
      });
    });
  }

  register(options: CodexJsonRouteOptions): CodexJsonRouteRegistration {
    if (this.#active !== undefined) {
      throw new Error("The Codex JSON transport already has an active route.");
    }
    const route: ActiveCodexJsonRoute = {
      budget: new CodexJsonRouteBudget(options),
      options,
      released: false,
    };
    this.#active = route;
    if (this.#outcome === undefined) {
      this.drainIdle(route);
    } else {
      options.onFailure(transportOutcomeEffect(this.#outcome));
    }
    return {
      release: () => {
        if (route.released) return;
        route.released = true;
        if (this.#active === route) this.#active = undefined;
      },
    };
  }

  release(): void {
    if (this.#released) return;
    this.#released = true;
    this.#active = undefined;
    this.#waiters.clear();
  }

  write(record: string): void {
    const accepted = this.offerInput(Buffer.from(`${record}\n`, "utf8"));
    if (!accepted) {
      this.fail(new CodexTransportFailure("input_limit_exceeded"));
    }
  }

  private acceptIdle(record: CodexJsonRecord): void {
    if (!this.#idleBudget.acceptRecord(record)) {
      this.fail(
        new CodexTransportFailure(idleRouteOptions.outputFailureReason),
      );
      return;
    }
    this.#idleRecords.push(record);
  }

  private acceptRecord(record: CodexJsonRecord): void {
    const route = this.#active;
    if (route === undefined) {
      this.acceptIdle(record);
      return;
    }
    if (!route.budget.acceptRecord(record)) {
      this.fail(new CodexTransportFailure(route.options.outputFailureReason));
      return;
    }
    let disposition: CodexJsonRecordDisposition;
    try {
      disposition = route.options.onRecord(record.value);
    } catch (error) {
      this.failObservation(error);
      return;
    }
    if (disposition === "defer") this.acceptIdle(record);
  }

  private decodeRecord(bytes: Buffer): unknown {
    let line: string;
    try {
      line = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (error) {
      if (error instanceof TypeError) {
        throw new CodexTransportFailure("protocol_invalid");
      }
      throw error;
    }
    try {
      return JSON.parse(line);
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new CodexTransportFailure("protocol_invalid");
      }
      throw error;
    }
  }

  private canDrain(route: ActiveCodexJsonRoute): boolean {
    return (
      this.#outcome === undefined && this.#active === route && !route.released
    );
  }

  private drainIdle(route: ActiveCodexJsonRoute): void {
    if (this.#idleRecords.length === 0) {
      this.#idleBudget = new CodexJsonRouteBudget(idleRouteOptions);
      return;
    }
    const records = this.#idleRecords.splice(0);
    const deferred: CodexJsonRecord[] = [];
    let processed = 0;
    records.some((record) => {
      if (!this.canDrain(route)) return true;
      if (!route.budget.acceptRecord(record)) {
        this.fail(new CodexTransportFailure(route.options.outputFailureReason));
        return true;
      }
      processed += 1;
      let disposition: CodexJsonRecordDisposition;
      try {
        disposition = route.options.onRecord(record.value);
      } catch (error) {
        this.failObservation(error);
        return true;
      }
      if (disposition === "defer") deferred.push(record);
      return false;
    });
    this.#idleRecords.unshift(...deferred, ...records.slice(processed));
    this.rebuildIdleBudget();
  }

  private fail(failure: CodexTransportFailure): void {
    this.finish({ failure, kind: "failure" });
  }

  private failDefect(defect: unknown): void {
    this.finish({ defect, kind: "defect" });
  }

  private failObservation(error: unknown): void {
    if (error instanceof CodexTransportFailure) {
      this.fail(error);
      return;
    }
    if (error instanceof CodexProbeFailure) {
      this.fail(new CodexTransportFailure("protocol_invalid"));
      return;
    }
    this.failDefect(error);
  }

  /** A record the process left unfinished is invalid, and the process ended too. */
  private finalizePending(exit?: ManagedProcessExit): boolean {
    if (this.#pendingRawBytes === 0) return true;
    this.fail(new CodexTransportFailure("protocol_invalid", exit, true));
    return false;
  }

  private finish(outcome: CodexTransportOutcome): void {
    if (this.#outcome !== undefined) return;
    this.#outcome = outcome;
    const effect = transportOutcomeEffect(outcome);
    this.#active?.options.onFailure(effect);
    this.#waiters.forEach((resume) => {
      resume(effect);
    });
    this.#waiters.clear();
  }

  private partialWithinBounds(): boolean {
    const budget = this.#active?.budget ?? this.#idleBudget;
    return budget.acceptsPartial(
      this.#pendingRawBytes,
      this.#pendingChunkIds.size,
    );
  }

  private rebuildIdleBudget(): void {
    this.#idleBudget = new CodexJsonRouteBudget(idleRouteOptions);
    this.#idleRecords.every((record) => {
      if (this.#idleBudget.acceptRecord(record)) return true;
      this.fail(
        new CodexTransportFailure(idleRouteOptions.outputFailureReason),
      );
      return false;
    });
  }

  private recordWithinAbsoluteBounds(
    rawBytes: number,
    chunkCount: number,
  ): boolean {
    const options = this.#active?.options ?? idleRouteOptions;
    return (
      rawBytes <= options.maximumBytes && chunkCount <= options.maximumChunks
    );
  }

  private appendPartial(remainder: Buffer, chunkId: number): void {
    if (remainder.byteLength > 0) {
      this.#pendingParts.push(Buffer.from(remainder));
      this.#pendingRawBytes += remainder.byteLength;
      this.#pendingChunkIds.add(chunkId);
    }
    if (this.partialWithinBounds()) return;
    this.fail(new CodexTransportFailure(this.outputFailureReason()));
  }

  private consumeStdoutChunk(
    chunk: Buffer,
    chunkId: number,
    offset: number,
  ): void {
    if (offset >= chunk.byteLength || this.#outcome !== undefined) return;
    const newline = chunk.indexOf(newlineByte, offset);
    if (newline === -1) {
      this.appendPartial(chunk.subarray(offset), chunkId);
      return;
    }
    this.processRecordSegment(chunk.subarray(offset, newline), chunkId);
    this.consumeStdoutChunk(chunk, chunkId, newline + 1);
  }

  private outputFailureReason(): Extract<
    CodexTransportFailureReason,
    "output_limit_exceeded" | "protocol_invalid"
  > {
    return (
      this.#active?.options.outputFailureReason ??
      idleRouteOptions.outputFailureReason
    );
  }

  private processRecordSegment(segment: Buffer, chunkId: number): void {
    const bytes =
      this.#pendingParts.length === 0
        ? segment
        : Buffer.concat([...this.#pendingParts, segment]);
    const chunkIds = [...this.#pendingChunkIds, chunkId];
    this.#pendingParts.length = 0;
    this.#pendingRawBytes = 0;
    this.#pendingChunkIds.clear();
    const rawBytes = bytes.byteLength + 1;
    if (!this.recordWithinAbsoluteBounds(rawBytes, chunkIds.length)) {
      this.fail(new CodexTransportFailure(this.outputFailureReason()));
      return;
    }
    try {
      this.acceptRecord({
        chunkIds,
        rawBytes,
        value: this.decodeRecord(bytes),
      });
    } catch (error) {
      if (error instanceof CodexTransportFailure) this.fail(error);
      else this.failDefect(error);
    }
  }
}
