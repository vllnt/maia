// Provenance: a reviewed port of an earlier private harness configuration
// extensions/pi-safety/destructive-guard.ts (tokenizer and home expansion) at
// commit b90808fbd2e51301ab8351367c69c5166c44ead7, rewritten without loops for
// the Maia lint rules (D-069).
import { basename } from "node:path";

const LITERAL_DOLLAR = "\u{E000}";
const LITERAL_TILDE = "\u{E001}";
const EXPANDED_HOME = "\u{E002}";
const HOME_VARIABLE = /\$(?:HOME|\{HOME\})/gu;
const SEPARATORS = new Set(["\n", "\r", "&", "(", ")", ";", "|"]);
const WHITESPACE = /\s/u;

type Quote = "double" | "single";

/** The code points of a string, without splitting surrogate pairs. */
export const codePoints = (text: string): readonly string[] =>
  text.match(/[\s\S]/gu) ?? [];

type TokenizerState = {
  escaped: boolean;
  quote?: Quote;
  segment: string[];
  readonly segments: (readonly string[])[];
  token: string;
};

const finishToken = (state: TokenizerState): void => {
  if (state.token.length === 0) return;
  state.segment.push(state.token.replaceAll(HOME_VARIABLE, EXPANDED_HOME));
  state.token = "";
};

const finishSegment = (state: TokenizerState): void => {
  finishToken(state);
  if (state.segment.length === 0) return;
  state.segments.push(state.segment);
  state.segment = [];
};

const escapedCharacter = (character: string): string => {
  if (character === "$") return LITERAL_DOLLAR;
  return character === "~" ? LITERAL_TILDE : character;
};

const quotedCharacter = (quote: Quote | undefined, character: string) => {
  if (character === "$" && quote === "single") return LITERAL_DOLLAR;
  if (character === "~" && quote !== undefined) return LITERAL_TILDE;
  return character;
};

const toggledQuote = (
  quote: Quote | undefined,
  character: string,
): undefined | { readonly quote?: Quote } => {
  if (character === "'" && quote !== "double") {
    return quote === "single" ? {} : { quote: "single" };
  }
  if (character === '"' && quote !== "single") {
    return quote === "double" ? {} : { quote: "double" };
  }
  return undefined;
};

const splitCharacter = (state: TokenizerState, character: string): boolean => {
  if (state.quote !== undefined) return false;
  if (SEPARATORS.has(character)) {
    finishSegment(state);
    return true;
  }
  if (!WHITESPACE.test(character)) return false;
  finishToken(state);
  return true;
};

const step = (state: TokenizerState, character: string): TokenizerState => {
  if (state.escaped) {
    state.token += escapedCharacter(character);
    state.escaped = false;
    return state;
  }
  if (character === "\\" && state.quote !== "single") {
    state.escaped = true;
    return state;
  }
  const toggled = toggledQuote(state.quote, character);
  if (toggled !== undefined) {
    state.quote = toggled.quote;
    return state;
  }
  if (splitCharacter(state, character)) return state;
  state.token += quotedCharacter(state.quote, character);
  return state;
};

/**
 * Splits a shell command into straight-line segments at `;`, `|`, `&`,
 * parentheses and newlines, honoring quotes and backslash escapes. Quoting
 * keeps `$` and `~` literal where the shell would not expand them.
 */
export const tokenizeSegments = (
  command: string,
): readonly (readonly string[])[] => {
  const state = codePoints(command).reduce(step, {
    escaped: false,
    segment: [],
    segments: [],
    token: "",
  });
  if (state.escaped) state.token += "\\";
  finishSegment(state);
  return state.segments;
};

/** Restores the literal `$` and `~` of a token that a nested shell re-parses. */
export const restoreLiterals = (token: string): string =>
  token.replaceAll(LITERAL_DOLLAR, "$").replaceAll(LITERAL_TILDE, "~");

const expandTilde = (target: string, homeDirectory: string): string => {
  if (target === "~" || target.startsWith("~/")) {
    return `${homeDirectory}${target.slice(1)}`;
  }
  if (target === "~root" || target.startsWith("~root/")) {
    return `/root${target.slice(5)}`;
  }
  const homeName = basename(homeDirectory);
  return target === `~${homeName}` || target.startsWith(`~${homeName}/`)
    ? `${homeDirectory}${target.slice(homeName.length + 1)}`
    : target;
};

/** Expands `$HOME`, `${HOME}`, `~`, `~root` and `~<user>` the way a shell would. */
export const expandHome = (target: string, homeDirectory: string): string =>
  expandTilde(
    target
      .replaceAll(EXPANDED_HOME, homeDirectory)
      .replaceAll(HOME_VARIABLE, homeDirectory),
    homeDirectory,
  );
