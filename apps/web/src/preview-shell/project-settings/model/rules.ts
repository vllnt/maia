/**
 * Pure rules of Project Settings. The limits copy
 * `packages/protocol/src/project-workspace/policy/policy.ts` (the preview
 * imports no protocol runtime); `rules.test.ts` holds each one at its edge.
 */

import type {
  ChangeLine,
  CoordinatorGrant,
  GuardLimitKey,
  KnowledgeFile,
} from "./model";

export const MAX_PROJECT_INSTRUCTIONS_BYTES = 16_384;
export const MAX_KNOWLEDGE_FILES = 256;
export const MAX_KNOWLEDGE_BYTES = 16_777_216;

export const GUARD_LIMIT_KEYS: readonly GuardLimitKey[] = [
  "maxDepth",
  "maxLiveChildren",
  "maxMessagesPerMinute",
  "maxLeasesPerSession",
];

const utf8 = new TextEncoder();

export const bytesOf = (text: string) => utf8.encode(text).byteLength;

/** `512 B`, `12 KB`, `1.5 MB`, in powers of 1024. */
export const sizeOf = (bytes: number) => {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1_048_576) return `${String(Math.round(bytes / 1024))} KB`;
  const megabytes = bytes / 1_048_576;
  return `${megabytes < 10 ? megabytes.toFixed(1) : String(Math.round(megabytes))} MB`;
};

export const instructionsErrorOf = (text: string): string | undefined => {
  const bytes = bytesOf(text);
  return bytes > MAX_PROJECT_INSTRUCTIONS_BYTES
    ? `The instructions are ${String(bytes)} bytes; the limit is ${String(MAX_PROJECT_INSTRUCTIONS_BYTES)}.`
    : undefined;
};

/**
 * The change as lines: the shared head and tail stay, the middle reads as
 * removed lines, then added ones. Enough for a confirmation preview.
 */
export const changeLinesOf = (
  before: string,
  after: string,
): readonly ChangeLine[] => {
  const old = before.split("\n");
  const next = after.split("\n");
  const shortest = Math.min(old.length, next.length);
  const head = old.findIndex((line, index) => line !== next[index]);
  const start = head === -1 ? shortest : Math.min(head, shortest);
  const tailOf = (offset: number): boolean =>
    offset < shortest - start &&
    old[old.length - 1 - offset] === next[next.length - 1 - offset];
  const tail = Array.from({ length: shortest - start + 1 }, (_, n) => n).find(
    (n) => !tailOf(n),
  );
  const end = tail ?? 0;
  const lineOf =
    (kind: ChangeLine["kind"], side: "new" | "old", from: number) =>
    (text: string, index: number): ChangeLine => ({
      id: `${side}-${String(from + index + 1)}`,
      kind,
      text,
    });
  return [
    ...old.slice(0, start).map(lineOf("kept", "old", 0)),
    ...old.slice(start, old.length - end).map(lineOf("removed", "old", start)),
    ...next.slice(start, next.length - end).map(lineOf("added", "new", start)),
    ...old.slice(old.length - end).map(lineOf("kept", "old", old.length - end)),
  ];
};

export const knowledgeBytesOf = (files: readonly KnowledgeFile[]) =>
  files.reduce((total, file) => total + file.bytes, 0);

export const guardLimitLabelOf = (key: GuardLimitKey) => {
  switch (key) {
    case "maxDepth":
      return "Session depth";
    case "maxLeasesPerSession":
      return "Leases per Session";
    case "maxLiveChildren":
      return "Live child Sessions";
    case "maxMessagesPerMinute":
      return "Messages per minute";
  }
};

export const coordinatorGrantLabelOf = (grant: CoordinatorGrant) => {
  switch (grant) {
    case "answer":
      return "Answer questions";
    case "decide":
      return "Answer and approve";
    case "none":
      return "Leave them to people";
  }
};
