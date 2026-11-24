import {
  MAX_PROJECT_KNOWLEDGE_BYTES,
  MAX_PROJECT_KNOWLEDGE_FILE_BYTES,
  MAX_PROJECT_KNOWLEDGE_FILES,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

type SizedFile = { readonly bytes: number; readonly path: string };

const refusal = (message: string) =>
  makeNodeRuntimeError("frame_invalid", message);

const requireFileWithinCap = ({ bytes, path }: SizedFile): void => {
  if (bytes > MAX_PROJECT_KNOWLEDGE_FILE_BYTES)
    throw refusal(
      `The file ${path} is ${String(bytes)} bytes, over the per-file cap of ${String(MAX_PROJECT_KNOWLEDGE_FILE_BYTES)} bytes (1 MiB).`,
    );
};

/**
 * What the Project's set would hold once `incoming` lands over `stored`: an
 * incoming path that exists replaces the stored file. Refuses, naming the
 * cap, a file over the per-file cap, a set over the file cap and a set over
 * the Project's byte cap. It runs before the Node keeps a byte.
 */
export const projectedKnowledge = (
  stored: readonly SizedFile[],
  incoming: readonly SizedFile[],
): {
  readonly fileCount: number;
  readonly replaced: number;
  readonly totalBytes: number;
} => {
  incoming.forEach(requireFileWithinCap);
  const merged = new Map(stored.map(({ bytes, path }) => [path, bytes]));
  const replaced = incoming.filter(({ path }) => merged.has(path)).length;
  incoming.forEach(({ bytes, path }) => merged.set(path, bytes));
  const fileCount = merged.size;
  const totalBytes = [...merged.values()].reduce(
    (sum, bytes) => sum + bytes,
    0,
  );
  if (fileCount > MAX_PROJECT_KNOWLEDGE_FILES)
    throw refusal(
      `The Project would hold ${String(fileCount)} files, over the cap of ${String(MAX_PROJECT_KNOWLEDGE_FILES)} files.`,
    );
  if (totalBytes > MAX_PROJECT_KNOWLEDGE_BYTES)
    throw refusal(
      `The Project would hold ${String(totalBytes)} bytes, over the per-Project cap of ${String(MAX_PROJECT_KNOWLEDGE_BYTES)} bytes (16 MiB).`,
    );
  return { fileCount, replaced, totalBytes };
};
