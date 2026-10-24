import type { LocalNodeRequestPayload } from "@maiaos/protocol";

export type LocalNodeRequestOptions = {
  /**
   * The instant, on the caller's `Clock.monotonicTimeNanos`, after which it
   * stops waiting. An in-process requester on the same `Clock` can act on it;
   * the SDK's own requesters ignore it.
   */
  readonly deadlineAt?: bigint;
  readonly messageId: string;
  readonly signal?: AbortSignal;
};

export type LocalNodeRequester = <TOutput>(
  payload: LocalNodeRequestPayload,
  outputSchema: { readonly parse: (value: unknown) => TOutput },
  options: LocalNodeRequestOptions,
) => Promise<TOutput>;
