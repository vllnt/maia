export const MAX_TURN_INPUT_BYTES = 16 * 1024;
/**
 * Turns a Session holds at once, queued, dispatching and running together; a
 * send past it fails as `turn_queue_full`.
 */
export const MAX_SESSION_PENDING_TURNS = 8;
/** The start of a queued turn's input that `turn.queue.list` shows. */
export const MAX_TURN_QUEUE_PREVIEW_BYTES = 160;
export const MAX_TURN_RESPONSE_BYTES = 32 * 1024;
/** Turns one wait may watch. */
export const MAX_TURN_WAIT_IDS = 16;
/**
 * The longest a single wait holds a request. It stays below the SDK's
 * 5-second Node API request deadline, past which a client reports the outcome
 * unknown, and it bounds how long a wait keeps one of the Node's bounded request
 * permits (6 for operator and coordinator requests, 4 for Session
 * credentials). A longer wait needs a per-operation deadline and its own
 * admission pool first; until then callers repeat the wait.
 */
export const MAX_TURN_WAIT_MILLISECONDS = 4000;
/**
 * How long a runtime has to confirm it stopped a turn. When a person's
 * interrupt outlasts it, the Node stops the worker and waits for its
 * process tree to end, at most `TURN_STOP_TEARDOWN_MS`, before it answers.
 */
export const TURN_STOP_WINDOW_MS = 8000;
/** The longest the Node waits for a stopped worker's process tree to end. */
export const TURN_STOP_TEARDOWN_MS = 2000;
/**
 * The client's deadline for `turn.interrupt`: the stop window and the
 * teardown, plus 5 s for a slow host, so the Node answers first.
 */
export const TURN_INTERRUPT_DEADLINE_MS =
  TURN_STOP_WINDOW_MS + TURN_STOP_TEARDOWN_MS + 5000;
/**
 * The media types a turn's attachment may have: the images every executor
 * that declares `attachments` takes as native input, and the pages and
 * drawings it reads as text (`TURN_ATTACHMENT_TEXT_MEDIA_TYPES`). The Node's
 * type setting narrows this set and never widens it, so a file the Node
 * admits is a file an executor can read.
 */
export const TURN_ATTACHMENT_MEDIA_TYPES = [
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/svg+xml",
  "image/webp",
  "text/html",
] as const;
export type TurnAttachmentMediaType =
  (typeof TURN_ATTACHMENT_MEDIA_TYPES)[number];
/**
 * The attachment types that are UTF-8 text: an executor reads them as text,
 * and a client shows them in a sandbox, a page in a frame that runs no
 * script and a drawing as an image.
 */
export const TURN_ATTACHMENT_TEXT_MEDIA_TYPES = [
  "image/svg+xml",
  "text/html",
] as const;
export type TurnAttachmentTextMediaType =
  (typeof TURN_ATTACHMENT_TEXT_MEDIA_TYPES)[number];
const TEXT_TYPES: readonly string[] = TURN_ATTACHMENT_TEXT_MEDIA_TYPES;
export const isTextTurnAttachment = (
  mediaType: string,
): mediaType is TurnAttachmentTextMediaType => TEXT_TYPES.includes(mediaType);
/** Attachments one `turn.send` carries at most. */
export const MAX_TURN_ATTACHMENTS = 4;
/**
 * The most bytes one turn's attachments carry together, and the ceiling and
 * default of the Node's size cap. The files travel base64-encoded inside the
 * request, 4 characters for each 3 bytes: at this size they encode to 699,052
 * characters, so a send with its text and every other field stays inside the
 * Node API's 1 MiB request body. Attachments over 1 MiB wait for a transport
 * of their own.
 */
export const MAX_TURN_ATTACHMENT_BYTES = 512 * 1024;
/** The most characters an attachment's file name holds. */
export const MAX_TURN_ATTACHMENT_NAME_LENGTH = 128;
/** A name the Node shows but never opens as a path: no `.` or `..`, path separator or control character. */
export const isPlainTurnAttachmentName = (name: string): boolean =>
  name !== "." && name !== ".." && !/[/\\]|\p{Cc}/u.test(name);
/** The `[node]` keys of `config.toml` that bound attachments, named in every refusal. */
export const TURN_ATTACHMENT_SETTINGS = {
  maxBytes: "node.turn_attachment_max_bytes",
  mediaTypes: "node.turn_attachment_types",
} as const;

/** What a Node accepts on a turn: the total size cap and the media type allow-list. */
export type TurnAttachmentLimits = {
  readonly maxBytes: number;
  readonly mediaTypes: readonly TurnAttachmentMediaType[];
};

/** A file as a client knows it before it sends any byte. */
export type TurnAttachmentCandidate = {
  readonly byteLength: number;
  readonly mediaType: string;
  readonly name: string;
};

/** The base64 text of `byteLength` bytes is this long. */
export const base64Length = (byteLength: number): number =>
  Math.ceil(byteLength / 3) * 4;

/**
 * The bytes a canonical base64 text decodes to. Canonical padding is at most
 * two `=` at the end, so the last two characters are all it reads.
 */
export const base64ByteLength = (data: string): number => {
  const padding = data.endsWith("==") ? 2 : Number(data.endsWith("="));
  return (data.length / 4) * 3 - padding;
};

/** The reason files of these sizes together pass the size cap, or `undefined` when they fit. */
export const turnAttachmentSizeRefusal = (
  limits: TurnAttachmentLimits,
  candidates: readonly Pick<TurnAttachmentCandidate, "byteLength">[],
): string | undefined => {
  const total = candidates.reduce((sum, { byteLength }) => sum + byteLength, 0);
  return total > limits.maxBytes
    ? `Attachments total ${String(total)} bytes; this Node accepts at most ${String(limits.maxBytes)} (${TURN_ATTACHMENT_SETTINGS.maxBytes}).`
    : undefined;
};

/**
 * The first reason attachments break the limits, or `undefined` when they pass.
 * The Node applies it to what arrives and a client applies it to what it
 * would send, so one check refuses a file before any of its bytes leave and
 * again before the Node stores any. The message names the setting to change.
 */
export const turnAttachmentRefusal = (
  limits: TurnAttachmentLimits,
  candidates: readonly TurnAttachmentCandidate[],
): string | undefined => {
  const allowed: readonly string[] = limits.mediaTypes;
  const disallowed = candidates.find(
    ({ mediaType }) => !allowed.includes(mediaType),
  );
  if (disallowed !== undefined)
    return `Attachment "${disallowed.name}" is ${disallowed.mediaType}; this Node accepts ${limits.mediaTypes.join(", ") || "no type"} (${TURN_ATTACHMENT_SETTINGS.mediaTypes}).`;
  return turnAttachmentSizeRefusal(limits, candidates);
};

/** The bytes from `from` as lowercase hex, as file signatures list their bytes. */
const hexAt = (bytes: Uint8Array, from: number, length: number): string =>
  Array.from(bytes.subarray(from, from + length), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

/** The bytes as text, or `undefined` when they are not UTF-8. The decoder drops a leading byte order mark. */
const utf8Text = (bytes: Uint8Array): string | undefined => {
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return undefined;
  }
};

/**
 * A drawing: an optional XML declaration, comments or doctype, then the `<svg`
 * element. A comment body never spans `-->`, so each character has one match
 * and the cost stays linear in the text.
 */
const SVG_START =
  /^(?:<\?xml[^>]*>\s*)?(?:<!--(?:[^-]|-(?!->))*-->\s*|<!doctype\s+svg[^>]*>\s*)*<svg[\s/>]/iu;

/** A page: the HTML openings of the WHATWG MIME sniffing rules. */
const HTML_START =
  /^<(?:!doctype\s+html|html|head|script|iframe|h1|div|font|table|a|style|title|b|body|br|p|!--)[\s>]/iu;

/** The text type UTF-8 bytes show by how they start, or `undefined`. */
const detectTextMediaType = (
  bytes: Uint8Array,
): TurnAttachmentTextMediaType | undefined => {
  const text = utf8Text(bytes);
  if (text === undefined) return undefined;
  const start = text.trimStart();
  if (SVG_START.test(start)) return "image/svg+xml";
  return HTML_START.test(start) ? "text/html" : undefined;
};

/**
 * The media type a file's bytes show, or `undefined` for a type attachments
 * do not take: an image by its leading signature, a drawing or a page by
 * UTF-8 text that opens as one. A claimed type counts when it matches this.
 */
export const detectTurnAttachmentMediaType = (
  bytes: Uint8Array,
): TurnAttachmentMediaType | undefined => {
  const head = hexAt(bytes, 0, 8);
  if (head === "89504e470d0a1a0a") return "image/png";
  if (head.startsWith("ffd8ff")) return "image/jpeg";
  if (head.startsWith("474946383761") || head.startsWith("474946383961"))
    return "image/gif";
  if (head.startsWith("52494646") && hexAt(bytes, 8, 4) === "57454250")
    return "image/webp";
  return detectTextMediaType(bytes);
};
