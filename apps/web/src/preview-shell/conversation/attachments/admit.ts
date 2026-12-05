import {
  isPlainTurnAttachmentName,
  MAX_TURN_ATTACHMENT_NAME_LENGTH,
  MAX_TURN_ATTACHMENTS,
} from "@maiaos/protocol";

import type {
  AttachmentPolicy,
  AttachmentUpload,
  ReadFiles,
} from "../../frame";

/** A file waiting in the composer for the next message. */
export type HeldFile = AttachmentUpload & { readonly id: string };

/** What the composer holds for the next message: the files, the Session's policy, and what the last add left to say. */
export type HeldFiles = {
  readonly files: readonly HeldFile[];
  /** The id the next file takes. */
  readonly next: number;
  /** Absent until the Node answered. */
  readonly policy?: AttachmentPolicy;
  /** What the last add left to say; `undefined` when it said nothing. */
  readonly problem?: string | undefined;
  /** Files read before the Node answered with the policy; the policy judges them when it arrives. */
  readonly waiting?: ReadFiles;
};

export const NO_FILES: HeldFiles = { files: [], next: 1 };

/**
 * Takes files the person added: held until the policy arrives when the
 * Node has not answered yet, so a paste right after a chat opens stays,
 * and judged at once otherwise.
 */
export const addRead = (held: HeldFiles, read: ReadFiles): HeldFiles => {
  if (held.policy !== undefined) return admit(held, read);
  const { waiting } = held;
  return {
    ...held,
    waiting:
      waiting === undefined
        ? read
        : {
            files: [...waiting.files, ...read.files],
            unreadable: [...waiting.unreadable, ...read.unreadable],
          },
  };
};

/** The policy the Node answered with, and the files that waited for it, judged now. */
export const withPolicy = (
  held: HeldFiles,
  policy: AttachmentPolicy,
): HeldFiles => {
  const { waiting, ...rest } = held;
  const answered = { ...rest, policy };
  return waiting === undefined ? answered : admit(answered, waiting);
};

/** The plain names of the file types a Node takes. */
const TYPE_NAMES: Readonly<Record<string, string>> = {
  ["image/gif"]: "GIF",
  ["image/jpeg"]: "JPEG",
  ["image/png"]: "PNG",
  ["image/svg+xml"]: "SVG",
  ["image/webp"]: "WebP",
  ["text/html"]: "HTML",
};

/** "PNG, JPEG and GIF": the types in a sentence. */
export const typesText = (mediaTypes: readonly string[]): string => {
  const names = mediaTypes.map((type) => TYPE_NAMES[type] ?? type);
  const last = names.at(-1);
  if (names.length <= 1 || last === undefined) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${last}`;
};

/** A size as a person reads it: bytes, KB or MB. */
export const sizeText = (bytes: number): string => {
  if (bytes < 1024) return `${String(bytes)} bytes`;
  if (bytes < 1024 * 1024) return `${String(Math.ceil(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

/** Why the "+" is off for this policy, or `undefined` when it takes files. */
export const offReason = (policy?: AttachmentPolicy): string | undefined => {
  if (policy === undefined) return "Checking which files this Session takes…";
  if (policy.status === "failed") return policy.text;
  if (!policy.accepted) return "This Session's agent does not take files.";
  if (policy.mediaTypes.length === 0)
    return "This Node takes no file types for messages.";
  return undefined;
};

/** Why one more file does not fit, or `undefined` when it does. */
const refusalOf = (
  file: AttachmentUpload,
  held: readonly HeldFile[],
  { maxBytes, mediaTypes }: { maxBytes: number; mediaTypes: readonly string[] },
): string | undefined => {
  if (file.name.length > MAX_TURN_ATTACHMENT_NAME_LENGTH)
    return `"${file.name}" has a name longer than ${String(MAX_TURN_ATTACHMENT_NAME_LENGTH)} characters. Rename it, then add it again.`;
  if (file.name === "" || !isPlainTurnAttachmentName(file.name))
    return `"${file.name}" has a name a message cannot carry: no path separator or control character. Rename it, then add it again.`;
  if (!mediaTypes.includes(file.mediaType))
    return `"${file.name}" is not a file this Session takes. It takes ${typesText(mediaTypes)} files.`;
  if (held.length >= MAX_TURN_ATTACHMENTS)
    return `A message takes at most ${String(MAX_TURN_ATTACHMENTS)} files. Remove one to add another.`;
  const total = held.reduce((sum, { byteLength }) => sum + byteLength, 0);
  return total + file.byteLength > maxBytes
    ? `"${file.name}" would bring this message to ${sizeText(total + file.byteLength)}. A message takes at most ${sizeText(maxBytes)} of files.`
    : undefined;
};

/**
 * Adds the files a person picked, in order, while each fits the Session's
 * policy. A file that does not fit stays out, and the first such file says
 * why, so every held file is one the Node takes.
 */
export const admit = (held: HeldFiles, read: ReadFiles): HeldFiles => {
  const { policy } = held;
  const off = offReason(policy);
  if (off !== undefined || policy?.status !== "ready")
    return { ...held, problem: off };
  const [unreadable] = read.unreadable;
  const start: HeldFiles = {
    ...held,
    problem:
      unreadable === undefined
        ? undefined
        : `Could not read "${unreadable}". Pick it again.`,
  };
  return read.files.reduce<HeldFiles>((current, file) => {
    const refusal = refusalOf(file, current.files, policy);
    if (refusal !== undefined)
      return { ...current, problem: current.problem ?? refusal };
    return {
      ...current,
      files: [
        ...current.files,
        { ...file, id: `file-${String(current.next)}` },
      ],
      next: current.next + 1,
    };
  }, start);
};
