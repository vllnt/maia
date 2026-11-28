import { setTimeout as sleep } from "node:timers/promises";

import type { LocalNodeClient } from "@maiaos/sdk";

/** What every seed step takes: the SDK client of the test Node. */
export type SeedContext = { readonly client: LocalNodeClient };

/** The request options of one seed request; each name gives a fixed message id. */
export const options = (name: string) => ({ messageId: `request_web_${name}` });

/** Runs `step` on each item, one after the other, and collects the results in order. */
export const inOrder = async <TItem, TResult>(
  items: readonly TItem[],
  step: (item: TItem, index: number) => Promise<TResult>,
): Promise<readonly TResult[]> =>
  items.reduce<Promise<readonly TResult[]>>(
    async (previous, item, index) => [
      ...(await previous),
      await step(item, index),
    ],
    Promise.resolve([]),
  );

const POLL_MS = 100;
const SETTLE_MS = 60_000;

/** One poll: the read, the test of its answer, and the words of a timeout. */
export type Poll<TValue> = {
  readonly done: (value: TValue) => boolean;
  readonly read: (attempt: number) => Promise<TValue>;
  readonly stuck: (value: TValue) => string;
};

/** Reads until `done` holds; throws `stuck` of the last answer after a minute. */
export const pollUntil = async <TValue>({
  done,
  read,
  stuck,
}: Poll<TValue>): Promise<TValue> => {
  const deadline = Date.now() + SETTLE_MS;
  const attempt = async (count: number): Promise<TValue> => {
    const value = await read(count);
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(stuck(value));
    await sleep(POLL_MS);
    return attempt(count + 1);
  };
  return attempt(0);
};

/** A change a person previews and then confirms with the preview's digest and proof. */
export type Confirmed<TInput, TResult> = {
  readonly confirm: (
    input: TInput & { readonly inputDigest: string; readonly proof: string },
    request: { readonly messageId: string },
  ) => Promise<TResult>;
  readonly input: TInput;
  readonly name: string;
  readonly preview: (
    input: TInput,
    request: { readonly messageId: string },
  ) => Promise<{ readonly inputDigest: string; readonly proof: string }>;
};

/** Previews a change, then confirms it as the preview sealed it. */
export const previewThenConfirm = async <TInput, TResult>({
  confirm,
  input,
  name,
  preview,
}: Confirmed<TInput, TResult>): Promise<TResult> => {
  const { inputDigest, proof } = await preview(
    input,
    options(`${name}_preview`),
  );
  return confirm({ ...input, inputDigest, proof }, options(`${name}_confirm`));
};
