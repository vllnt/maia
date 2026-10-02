import type { ProtocolRequestEnvelope, RuntimeParser } from "@maiaos/protocol";
import * as Effect from "effect/Effect";

import { executeMaiaRequest, fromPromiseTransport } from "./effect.js";

export type CancellationSignal = AbortSignal;

export type TransportRequestOptions = {
  readonly signal?: CancellationSignal;
};

export type MaiaTransport = {
  readonly request: (
    envelope: ProtocolRequestEnvelope<unknown>,
    options?: TransportRequestOptions,
  ) => Promise<unknown>;
};

export type RuntimeSchema<TValue> = RuntimeParser<TValue>;

export type MaiaRequest<TInput, TOutput> = {
  readonly inputSchema: RuntimeSchema<TInput>;
  readonly messageId: string;
  readonly outputSchema: RuntimeSchema<TOutput>;
  readonly payload: TInput;
  readonly signal?: CancellationSignal;
};

export type MaiaClient = {
  readonly request: <TInput, TOutput>(
    request: MaiaRequest<TInput, TOutput>,
  ) => Promise<TOutput>;
};

/** The Promise facade of the Effect request path over a caller's transport. */
export const createMaiaClient = (transport: MaiaTransport): MaiaClient => {
  const effectTransport = fromPromiseTransport(transport);
  return {
    request: (request) =>
      Effect.runPromise(executeMaiaRequest(effectTransport, request)),
  };
};
