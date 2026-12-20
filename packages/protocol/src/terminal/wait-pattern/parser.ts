import { MAX_GROUP_DEPTH, MAX_QUANTIFIER } from "./policy.js";

export type Predicate = (character: string) => boolean;
export type Expr =
  | {
      readonly body: Expr;
      readonly empty: boolean;
      readonly kind: "rep";
      readonly maximum?: number;
      readonly minimum: number;
    }
  | {
      readonly empty: boolean;
      readonly items: readonly Expr[];
      readonly kind: "alt";
    }
  | {
      readonly empty: boolean;
      readonly items: readonly Expr[];
      readonly kind: "seq";
    }
  | {
      readonly empty: false;
      readonly kind: "anchor";
      readonly side: "end" | "start";
    }
  | {
      readonly empty: false;
      readonly kind: "pred";
      readonly test: Predicate;
    };
export type Cursor = { readonly characters: readonly string[]; index: number };
type ClassAtom =
  | { readonly character: string; readonly kind: "char" }
  | { readonly kind: "pred"; readonly test: Predicate };

const isDigit = (character: string): boolean =>
  character >= "0" && character <= "9";
const isWord = (character: string): boolean =>
  isDigit(character) ||
  (character >= "A" && character <= "Z") ||
  (character >= "a" && character <= "z") ||
  character === "_";
const isSpace = (character: string): boolean => /^\s$/u.test(character);

const escapeAtom = (escaped: string): ClassAtom | undefined => {
  if (escaped === "d") return { kind: "pred", test: isDigit };
  if (escaped === "D") return { kind: "pred", test: (c) => !isDigit(c) };
  if (escaped === "w") return { kind: "pred", test: isWord };
  if (escaped === "W") return { kind: "pred", test: (c) => !isWord(c) };
  if (escaped === "s") return { kind: "pred", test: isSpace };
  if (escaped === "S") return { kind: "pred", test: (c) => !isSpace(c) };
  if (escaped === "n") return { character: "\n", kind: "char" };
  if (escaped === "r") return { character: "\r", kind: "char" };
  if (escaped === "t") return { character: "\t", kind: "char" };
  return /^[0-9A-Za-z]$/u.test(escaped)
    ? undefined
    : { character: escaped, kind: "char" };
};

const readClassAtom = (cursor: Cursor): ClassAtom | undefined => {
  const current = cursor.characters[cursor.index];
  if (current === undefined) return undefined;
  cursor.index += 1;
  if (current !== "\\") return { character: current, kind: "char" };
  const escaped = cursor.characters[cursor.index];
  if (escaped === undefined) return undefined;
  cursor.index += 1;
  return escapeAtom(escaped);
};

const rangePredicate = (from: string, to: string): Predicate | undefined => {
  const start = from.codePointAt(0);
  const end = to.codePointAt(0);
  if (start === undefined || end === undefined || start > end) return undefined;
  return (character) => {
    const code = character.codePointAt(0);
    return code !== undefined && code >= start && code <= end;
  };
};

const parseClassItems = (
  cursor: Cursor,
  items: readonly Predicate[],
): readonly Predicate[] | undefined => {
  if (cursor.characters[cursor.index] === "]") {
    cursor.index += 1;
    return items.length > 0 ? items : undefined;
  }
  const first = readClassAtom(cursor);
  if (first === undefined) return;
  if (
    cursor.characters[cursor.index] === "-" &&
    cursor.characters[cursor.index + 1] !== "]"
  ) {
    if (first.kind !== "char") return;
    cursor.index += 1;
    const second = readClassAtom(cursor);
    if (second?.kind !== "char") return;
    const range = rangePredicate(first.character, second.character);
    return range === undefined
      ? undefined
      : parseClassItems(cursor, [...items, range]);
  }
  const test: Predicate =
    first.kind === "pred"
      ? first.test
      : (character) => character === first.character;
  return parseClassItems(cursor, [...items, test]);
};

const parseClass = (cursor: Cursor): Expr | undefined => {
  const negated = cursor.characters[cursor.index] === "^";
  if (negated) cursor.index += 1;
  const items = parseClassItems(cursor, []);
  if (items === undefined) return undefined;
  return {
    empty: false,
    kind: "pred",
    test: negated
      ? (character) => !items.some((item) => item(character))
      : (character) => items.some((item) => item(character)),
  };
};

const readDigits = (cursor: Cursor, digits: string): string => {
  const current = cursor.characters[cursor.index];
  if (current === undefined || !isDigit(current)) return digits;
  cursor.index += 1;
  return readDigits(cursor, `${digits}${current}`);
};

const parseBraceBounds = (
  cursor: Cursor,
): undefined | { readonly maximum?: number; readonly minimum: number } => {
  const minimumText = readDigits(cursor, "");
  if (minimumText.length === 0) return undefined;
  const minimum = Number(minimumText);
  if (minimum > MAX_QUANTIFIER) return undefined;
  if (cursor.characters[cursor.index] === "}") {
    cursor.index += 1;
    return { maximum: minimum, minimum };
  }
  if (cursor.characters[cursor.index] !== ",") return undefined;
  cursor.index += 1;
  if (cursor.characters[cursor.index] === "}") {
    cursor.index += 1;
    return { minimum };
  }
  const maximumText = readDigits(cursor, "");
  if (maximumText.length === 0 || cursor.characters[cursor.index] !== "}")
    return undefined;
  cursor.index += 1;
  const maximum = Number(maximumText);
  return maximum < minimum || maximum > MAX_QUANTIFIER
    ? undefined
    : { maximum, minimum };
};

const EMPTY_EXPR: Expr = { empty: true, items: [], kind: "seq" };

const applyQuantifier = (cursor: Cursor, body: Expr): Expr | undefined => {
  const mark = cursor.characters[cursor.index];
  if (mark !== "*" && mark !== "+" && mark !== "?" && mark !== "{") return body;
  if (body.kind === "anchor") return;
  cursor.index += 1;
  const bounds =
    mark === "{"
      ? parseBraceBounds(cursor)
      : {
          ...(mark === "?" ? { maximum: 1 } : {}),
          minimum: mark === "+" ? 1 : 0,
        };
  if (bounds === undefined) return;
  if (cursor.characters[cursor.index] === "?") cursor.index += 1;
  const next = cursor.characters[cursor.index];
  if (next === "*" || next === "+" || next === "?" || next === "{") return;
  return body.empty || bounds.maximum === 0
    ? EMPTY_EXPR
    : { body, empty: false, kind: "rep", ...bounds };
};

const parseGroup = (cursor: Cursor, depth: number): Expr | undefined => {
  if (depth >= MAX_GROUP_DEPTH) return undefined;
  if (cursor.characters[cursor.index] === "?") {
    if (cursor.characters[cursor.index + 1] !== ":") return undefined;
    cursor.index += 2;
  }
  const inner = parseAlternation(cursor, depth + 1);
  if (inner === undefined || cursor.characters[cursor.index] !== ")")
    return undefined;
  cursor.index += 1;
  return inner;
};

const INVALID_ATOM = new Set(["*", "+", "?", "{", "}", "]"]);

const parseAtomEscape = (cursor: Cursor): Expr | undefined => {
  const escaped = cursor.characters[cursor.index];
  if (escaped === undefined) return;
  cursor.index += 1;
  const atom = escapeAtom(escaped);
  if (atom === undefined) return;
  return {
    empty: false,
    kind: "pred",
    test: atom.kind === "pred" ? atom.test : (c) => c === atom.character,
  };
};

const parseAtom = (cursor: Cursor, depth: number): Expr | undefined => {
  const current = cursor.characters[cursor.index];
  if (current === undefined || INVALID_ATOM.has(current)) return;
  cursor.index += 1;
  if (current === "(") return parseGroup(cursor, depth);
  if (current === "[") return parseClass(cursor);
  if (current === ".")
    return {
      empty: false,
      kind: "pred",
      test: (c) => c !== "\n" && c !== "\r",
    };
  if (current === "^") return { empty: false, kind: "anchor", side: "start" };
  if (current === "$") return { empty: false, kind: "anchor", side: "end" };
  if (current === "\\") return parseAtomEscape(cursor);
  return { empty: false, kind: "pred", test: (c) => c === current };
};

const parseSequence = (
  cursor: Cursor,
  depth: number,
  state: { readonly empty: boolean; readonly items: readonly Expr[] },
): Expr | undefined => {
  const current = cursor.characters[cursor.index];
  if (current === undefined || current === "|" || current === ")")
    return state.empty
      ? EMPTY_EXPR
      : { empty: false, items: state.items, kind: "seq" };
  const atom = parseAtom(cursor, depth);
  if (atom === undefined) return;
  const quantified = applyQuantifier(cursor, atom);
  return quantified === undefined
    ? undefined
    : parseSequence(cursor, depth, {
        empty: state.empty && quantified.empty,
        items: quantified.empty ? state.items : [...state.items, quantified],
      });
};

export const parseAlternation = (
  cursor: Cursor,
  depth: number,
): Expr | undefined => {
  const first = parseSequence(cursor, depth, { empty: true, items: [] });
  if (first === undefined) return;
  if (cursor.characters[cursor.index] !== "|") return first;
  cursor.index += 1;
  const rest = parseAlternation(cursor, depth);
  if (rest === undefined) return;
  if (first.empty && rest.empty) return EMPTY_EXPR;
  return {
    empty: false,
    items: rest.kind === "alt" ? [first, ...rest.items] : [first, rest],
    kind: "alt",
  };
};
