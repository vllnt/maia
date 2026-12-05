import { createHash } from "node:crypto";

import {
  isPlainTurnAttachmentName,
  isTextTurnAttachment,
  MAX_TURN_ATTACHMENT_NAME_LENGTH,
  type TurnAttachmentTextMediaType,
} from "@maiaos/protocol";
import { Option, Schema } from "effect";

/** A file a turn carried: its bytes, its media type and its name. */
export type AttachedFile = {
  readonly content: Uint8Array;
  readonly mediaType: string;
  readonly name: string;
};

/** A page or drawing a person's message carried, as its history names it. */
export type AttachmentTextReference = {
  readonly mediaType: TurnAttachmentTextMediaType;
  readonly name: string;
  readonly sha256: string;
};

const HEADER =
  /^Attached file ("(?:[^"\\]|\\.)*") \((image\/svg\+xml|text\/html), sha256 ([0-9a-f]{64})\):\n/u;

/**
 * A text attachment as the executor reads it: one header line that names
 * the file, its type and the digest of its bytes, then its text. The native
 * transcript keeps the block as sent, so a history read finds the file again
 * by the header (`attachmentTextReference`) and a client reads its bytes by
 * the digest.
 */
export const attachmentText = ({
  content,
  mediaType,
  name,
}: AttachedFile): string => {
  const sha256 = createHash("sha256").update(content).digest("hex");
  const text = new TextDecoder().decode(content);
  return `Attached file ${JSON.stringify(name)} (${mediaType}, sha256 ${sha256}):\n${text}`;
};

/** The string a header quotes as JSON, or none when the quote is not valid JSON. */
const unquoted = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.String),
);

const plainName = (quoted: string): string | undefined => {
  const name = Option.getOrUndefined(unquoted(quoted));
  return name !== undefined &&
    name.length > 0 &&
    name.length <= MAX_TURN_ATTACHMENT_NAME_LENGTH &&
    isPlainTurnAttachmentName(name)
    ? name
    : undefined;
};

/** The file a text block names when it opens with an attachment header, or `undefined`. */
export const attachmentTextReference = (
  text: string,
): AttachmentTextReference | undefined => {
  const match = HEADER.exec(text);
  if (match === null) return undefined;
  const [, quoted = "", mediaType = "", sha256 = ""] = match;
  const name = plainName(quoted);
  return name === undefined || !isTextTurnAttachment(mediaType)
    ? undefined
    : { mediaType, name, sha256 };
};
