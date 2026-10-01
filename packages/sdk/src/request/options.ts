import type { LocalNodeRequestPayload } from "@maiaos/protocol";

export type LocalNodeRequestOptions = {
  readonly messageId: string;
  readonly signal?: AbortSignal;
};

export type LocalNodeRequester = <TOutput>(
  payload: LocalNodeRequestPayload,
  outputSchema: { readonly parse: (value: unknown) => TOutput },
  options: LocalNodeRequestOptions,
) => Promise<TOutput>;
