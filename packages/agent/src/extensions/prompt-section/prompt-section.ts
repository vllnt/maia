// Provenance: framing reviewed from an earlier private harness configuration
// extensions/pi-tasks/task-text.ts (safeJsonLine, framePromptContribution) and
// extensions/pi-goal/prompt-frame.ts at commit
// b90808fbd2e51301ab8351367c69c5166c44ead7, rebuilt on Pi 1.0 system prompt
// sections (D-069).
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

const UNSAFE_CHARACTERS = /[&<>\u{2028}\u{2029}]/gu;

/** One bounded, untrusted runtime projection for a Pi system prompt section. */
export type PromptSection = {
  readonly bytes: number;
  readonly digest: string;
  readonly text: string;
};

/** A source-owned label and guidance line around untrusted data. */
export type PromptSectionInput = {
  readonly guidance: string;
  readonly label: string;
  readonly maximumBytes: number;
  readonly payload: unknown;
};

const unicodeEscape = (character: string): string =>
  `\\u${(character.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`;

/**
 * JSON with `&`, `<`, `>` and the line and paragraph separators written as
 * Unicode escapes, so data can never close the section's XML tag or open
 * another one.
 */
export const safeJson = (value: unknown): string =>
  JSON.stringify(value).replaceAll(UNSAFE_CHARACTERS, unicodeEscape);

/**
 * Renders `[LABEL] v1 sha256:<digest>`, the guidance line and the escaped
 * payload. The digest covers the guidance and the payload. Returns nothing
 * when the result exceeds `maximumBytes`.
 */
export const renderPromptSection = (
  input: PromptSectionInput,
): PromptSection | undefined => {
  const body = `${input.guidance}\n${safeJson(input.payload)}`;
  const digest = `sha256:${createHash("sha256").update(body).digest("hex")}`;
  const text = `[${input.label}] v1 ${digest}\n${body}`;
  const bytes = Buffer.byteLength(text, "utf8");
  return bytes > input.maximumBytes ? undefined : { bytes, digest, text };
};
