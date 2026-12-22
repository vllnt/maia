import {
  MAX_SHIP_BODY_BYTES,
  MAX_SHIP_MESSAGE_BYTES,
  MAX_SHIP_TITLE_BYTES,
} from "@maiaos/protocol";

const utf8 = new TextEncoder();

/** The longest prefix of `text` within `limit` UTF-8 bytes, cut at a code point. */
const withinBytes = (text: string, limit: number): string => {
  const bytes = utf8.encode(text);
  if (bytes.byteLength <= limit) return text;
  const cut = new TextDecoder().decode(bytes.subarray(0, limit));
  return cut.endsWith("\uFFFD") ? cut.slice(0, -1) : cut;
};

/** A line with every control character a title refuses turned to a space. */
const oneLine = (text: string): string =>
  text
    .replaceAll(/\p{Cc}/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();

/** Text with line breaks and tabs kept and every other control character dropped. */
const lines = (text: string): string =>
  text.replaceAll("\r\n", "\n").replaceAll(/[^\P{Cc}\n\t]/gu, "");

/**
 * A ship's default commit message: the Session's title, else the branch the
 * work is on. A person edits it in the preview.
 */
export const defaultMessage = (input: {
  readonly branch: string;
  readonly sessionTitle?: string;
}): string => {
  const subject = oneLine(input.sessionTitle ?? "");
  return withinBytes(
    subject.length > 0 ? subject : `Update ${input.branch}`,
    MAX_SHIP_MESSAGE_BYTES,
  );
};

/** A pull request title from a commit message: its first line. */
export const titleOf = (message: string): string =>
  withinBytes(oneLine(message.split("\n")[0] ?? ""), MAX_SHIP_TITLE_BYTES) ||
  "Update";

/**
 * A new pull request's default body: the repository's template when it has
 * one, else the commit message's lines after its subject.
 */
export const defaultBody = (input: {
  readonly message?: string;
  readonly template?: string;
}): string => {
  const source =
    input.template ?? (input.message ?? "").split("\n").slice(1).join("\n");
  const text = lines(source).trim();
  return text.length === 0 ? "" : withinBytes(text, MAX_SHIP_BODY_BYTES);
};
