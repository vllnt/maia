// Provenance: a reviewed port of sanitizeTitle and heuristicTitle from
// an earlier private harness configuration extensions/pi-session-title/title.ts at commit
// b90808fbd2e51301ab8351367c69c5166c44ead7, rewritten without loops for the
// Maia lint rules (D-069). The source's model-written titles are not ported.

const MAXIMUM_TITLE_CHARACTERS = 56;
const MAXIMUM_TITLE_WORDS = 6;
const MINIMUM_TITLE_WORDS = 2;
const FILLER = new Set([
  "a",
  "an",
  "help",
  "just",
  "me",
  "please",
  "that",
  "the",
  "this",
]);
const SMALL = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "by",
  "for",
  "in",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
]);
const ACRONYM =
  /^(?:api|cd|ci|css|db|html|http|js|json|llm|pr|rpc|sql|ts|tui|ui|ux)$/iu;
const ACKNOWLEDGEMENT =
  /^(?:continue|do it|go ahead|no|ok|okay|please continue|sounds good|thank you|thanks|yes)[\s!.]*$/iu;

const dropFiller = (words: readonly string[]): readonly string[] =>
  words.length > 0 && FILLER.has((words[0] ?? "").toLowerCase())
    ? dropFiller(words.slice(1))
    : words;

const casedWord = (word: string, index: number, count: number): string => {
  const lower = word.toLowerCase();
  if (index > 0 && index < count - 1 && SMALL.has(lower)) return lower;
  if (lower === "oauth") return "OAuth";
  if (ACRONYM.test(word)) return word.toUpperCase();
  return `${lower.charAt(0).toUpperCase()}${lower.slice(1)}`;
};

const clip = (title: string): string => {
  if (title.length <= MAXIMUM_TITLE_CHARACTERS) return title;
  const clipped = title.slice(0, MAXIMUM_TITLE_CHARACTERS);
  return clipped.slice(0, Math.max(0, clipped.lastIndexOf(" "))).trim();
};

const words = (raw: string): readonly string[] =>
  (
    raw
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .find(Boolean) ?? ""
  )
    .replace(/^(?:title|session|name)\s*[:\-–—]\s*/iu, "")
    .replaceAll(/^\*\*?|\*\*?$/gu, "")
    .replaceAll(/^["'`“”‘’]+|["'`“”‘’]+$/gu, "")
    .replaceAll(/[_./\\-]+/gu, " ")
    .replaceAll(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replaceAll(/[^\p{L}\p{N}+#.&/ ]+/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

/** A Title Case name of two to six words, or "" when none fits. */
export const sanitizeTitle = (raw: string): string => {
  const kept = dropFiller(words(raw)).slice(0, MAXIMUM_TITLE_WORDS);
  if (kept.length < MINIMUM_TITLE_WORDS) return "";
  const title = clip(
    kept.map((word, index) => casedWord(word, index, kept.length)).join(" "),
  );
  return title.split(" ").length >= MINIMUM_TITLE_WORDS ? title : "";
};

/**
 * A title from the first sentence of a request, or "" for an acknowledgement
 * or an expanded resource such as a `<skill ...>` block, whose markup would
 * otherwise leak attribute values and paths into the name.
 */
export const heuristicTitle = (text: string): string => {
  const trimmed = text.trim();
  if (ACKNOWLEDGEMENT.test(trimmed) || trimmed.startsWith("<")) return "";
  const request = text
    .replace(/^\/\S+\s*/u, "")
    .replace(/^(?:please|hey|hi|hello|ok|okay|so)\b[\s,:-]*/iu, "");
  return sanitizeTitle(request.split(/[!.?](?:\s|$)/u)[0] ?? request);
};
