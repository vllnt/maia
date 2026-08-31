import { Buffer } from "node:buffer";

import { CliArgumentError } from "./arguments.js";

export type BoundedStdinRequest = {
  readonly label: string;
  readonly maxBytes: number;
  readonly maxChunks: number;
};

type CollectedStdin = {
  bytes: number;
  chunks: Buffer[];
};

type BoundedCollectionStep = {
  readonly collected: CollectedStdin;
  readonly iterator: AsyncIterator<string | Uint8Array>;
  readonly request: BoundedStdinRequest;
};

const collectNextChunk = async (step: BoundedCollectionStep): Promise<void> => {
  const next = await step.iterator.next();
  if (next.done === true) return;
  const buffer = Buffer.from(next.value);
  const nextBytes = step.collected.bytes + buffer.byteLength;
  if (
    nextBytes > step.request.maxBytes ||
    step.collected.chunks.length >= step.request.maxChunks
  ) {
    throw new CliArgumentError(
      `Standard input exceeds the bounded ${step.request.label} limit.`,
    );
  }
  step.collected.bytes = nextBytes;
  step.collected.chunks.push(buffer);
  await collectNextChunk(step);
};

export const readBoundedStdin = async (
  input: AsyncIterable<string | Uint8Array>,
  request: BoundedStdinRequest,
): Promise<string> => {
  const iterator = input[Symbol.asyncIterator]();
  const collected: CollectedStdin = { bytes: 0, chunks: [] };
  try {
    await collectNextChunk({ collected, iterator, request });
  } catch (error) {
    await Promise.resolve(iterator.return?.()).catch(() => false);
    throw error;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.concat(collected.chunks, collected.bytes),
    );
  } catch {
    throw new CliArgumentError("Standard input must contain valid UTF-8.");
  }
};
