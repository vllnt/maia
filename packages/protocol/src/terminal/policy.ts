export const MAX_TERMINAL_PAGE_SIZE = 100;
export const MAX_TERMINAL_EVENT_PAGE_SIZE = 32;
export const MAX_TERMINAL_CHUNK_PAGE_SIZE = 8;
export const MAX_TERMINAL_CHUNK_BYTES = 32 * 1024;
export const MIN_TERMINAL_WAIT_QUIET_MS = 100;
export const MAX_TERMINAL_WAIT_PATTERN_LENGTH = 256;
export const MAX_TERMINAL_WAIT_EXCERPT_BYTES = 4096;

const MAX_NFA_STATES = 512;
const MAX_QUANTIFIER = 64;
const MAX_GROUP_DEPTH = 16;

type Predicate = (character: string) => boolean;
type Expr =
  | {
      readonly body: Expr;
      readonly kind: "rep";
      readonly maximum?: number;
      readonly minimum: number;
    }
  | { readonly items: readonly Expr[]; readonly kind: "alt" }
  | { readonly items: readonly Expr[]; readonly kind: "seq" }
  | { readonly kind: "anchor"; readonly side: "end" | "start" }
  | { readonly kind: "pred"; readonly test: Predicate };
type Node =
  | {
      readonly kind: "anchor";
      readonly out: number;
      readonly side: "end" | "start";
    }
  | { readonly kind: "match" }
  | { readonly kind: "pred"; readonly out: number; readonly test: Predicate }
  | { readonly kind: "split"; readonly outA: number; readonly outB: number };
type Cursor = { readonly characters: readonly string[]; index: number };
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
  if (first === undefined) return undefined;
  if (
    first.kind === "char" &&
    cursor.characters[cursor.index] === "-" &&
    cursor.characters[cursor.index + 1] !== "]"
  ) {
    cursor.index += 1;
    const second = readClassAtom(cursor);
    if (second?.kind !== "char") return undefined;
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

const applyQuantifier = (cursor: Cursor, body: Expr): Expr | undefined => {
  const mark = cursor.characters[cursor.index];
  if (mark !== "*" && mark !== "+" && mark !== "?" && mark !== "{") return body;
  if (body.kind === "anchor") return undefined;
  cursor.index += 1;
  const bounds =
    mark === "{"
      ? parseBraceBounds(cursor)
      : {
          ...(mark === "?" ? { maximum: 1 } : {}),
          minimum: mark === "+" ? 1 : 0,
        };
  if (bounds === undefined) return undefined;
  if (cursor.characters[cursor.index] === "?") cursor.index += 1;
  const next = cursor.characters[cursor.index];
  if (next === "*" || next === "+" || next === "?" || next === "{")
    return undefined;
  return { body, kind: "rep", ...bounds };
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
    return { kind: "pred", test: (c) => c !== "\n" && c !== "\r" };
  if (current === "^") return { kind: "anchor", side: "start" };
  if (current === "$") return { kind: "anchor", side: "end" };
  if (current === "\\") return parseAtomEscape(cursor);
  return { kind: "pred", test: (c) => c === current };
};

const parseSequence = (
  cursor: Cursor,
  depth: number,
  items: readonly Expr[],
): Expr | undefined => {
  const current = cursor.characters[cursor.index];
  if (current === undefined || current === "|" || current === ")")
    return { items, kind: "seq" };
  const atom = parseAtom(cursor, depth);
  if (atom === undefined) return undefined;
  const quantified = applyQuantifier(cursor, atom);
  return quantified === undefined
    ? undefined
    : parseSequence(cursor, depth, [...items, quantified]);
};

const parseAlternation = (cursor: Cursor, depth: number): Expr | undefined => {
  const first = parseSequence(cursor, depth, []);
  if (first === undefined) return undefined;
  if (cursor.characters[cursor.index] !== "|") return first;
  cursor.index += 1;
  const rest = parseAlternation(cursor, depth);
  if (rest === undefined) return undefined;
  return {
    items: rest.kind === "alt" ? [first, ...rest.items] : [first, rest],
    kind: "alt",
  };
};

const pushNode = (nodes: Node[], node: Node): number | undefined => {
  if (nodes.length >= MAX_NFA_STATES) return undefined;
  nodes.push(node);
  return nodes.length - 1;
};

const lowerRepeated = (
  expr: Extract<Expr, { readonly kind: "rep" }>,
  next: number,
  nodes: Node[],
): number | undefined => {
  let tail: number | undefined = next;
  if (expr.maximum === undefined) {
    const split = pushNode(nodes, { kind: "match" });
    if (split === undefined) return undefined;
    const body = lowerExpr(expr.body, split, nodes);
    if (body === undefined) return undefined;
    nodes[split] = { kind: "split", outA: body, outB: next };
    tail = split;
  } else {
    tail = Array.from({ length: expr.maximum - expr.minimum }).reduce<
      number | undefined
    >((current) => {
      if (current === undefined) return;
      const body = lowerExpr(expr.body, current, nodes);
      return body === undefined
        ? undefined
        : pushNode(nodes, { kind: "split", outA: body, outB: next });
    }, tail);
  }
  return Array.from({ length: expr.minimum }).reduce<number | undefined>(
    (current) =>
      current === undefined ? undefined : lowerExpr(expr.body, current, nodes),
    tail,
  );
};

const lowerExpr = (
  expr: Expr,
  next: number,
  nodes: Node[],
): number | undefined => {
  if (expr.kind === "pred")
    return pushNode(nodes, { kind: "pred", out: next, test: expr.test });
  if (expr.kind === "anchor")
    return pushNode(nodes, { kind: "anchor", out: next, side: expr.side });
  if (expr.kind === "seq")
    return expr.items.reduceRight<number | undefined>(
      (tail, item) =>
        tail === undefined ? undefined : lowerExpr(item, tail, nodes),
      next,
    );
  if (expr.kind === "alt") {
    const start: number | undefined = undefined;
    return expr.items.reduceRight<number | undefined>((right, item) => {
      const left = lowerExpr(item, next, nodes);
      if (left === undefined) return;
      return right === undefined
        ? left
        : pushNode(nodes, { kind: "split", outA: left, outB: right });
    }, start);
  }
  return lowerRepeated(expr, next, nodes);
};

type StepContext = {
  atEnd: boolean;
  atStart: boolean;
  matched: boolean;
  readonly nodes: readonly Node[];
  readonly out: number[];
  readonly seen: Int32Array;
  stamp: number;
};

const addState = (context: StepContext, stateId: number): void => {
  if (context.seen[stateId] === context.stamp) return;
  context.seen[stateId] = context.stamp;
  const node = context.nodes[stateId];
  if (node === undefined) return;
  if (node.kind === "match") {
    context.matched = true;
    return;
  }
  if (node.kind === "split") {
    addState(context, node.outA);
    addState(context, node.outB);
    return;
  }
  if (node.kind === "anchor") {
    if (
      (node.side === "start" && context.atStart) ||
      (node.side === "end" && context.atEnd)
    )
      addState(context, node.out);
    return;
  }
  context.out.push(stateId);
};

const stepCharacter = (
  context: StepContext,
  start: number,
  character: string,
): boolean => {
  const previous = context.out.splice(0);
  context.stamp += 1;
  context.atStart = false;
  previous.forEach((stateId) => {
    const node = context.nodes[stateId];
    if (node?.kind === "pred" && node.test(character))
      addState(context, node.out);
  });
  addState(context, start);
  return context.matched;
};

const runNfa = (
  nodes: readonly Node[],
  start: number,
  text: string,
): boolean => {
  const characters = [...text[Symbol.iterator]()];
  const context: StepContext = {
    atEnd: characters.length === 0,
    atStart: true,
    matched: false,
    nodes,
    out: [],
    seen: new Int32Array(nodes.length),
    stamp: 1,
  };
  addState(context, start);
  if (context.matched) return true;
  return characters.some((character, index) => {
    context.atEnd = index + 1 === characters.length;
    return stepCharacter(context, start, character);
  });
};

/**
 * Compiles a bounded linear-time Thompson NFA matcher for `terminal.wait`.
 * Returns `undefined` when the pattern is empty, overlong, malformed, or uses
 * backreferences, lookarounds, or state expansion above the 512-state cap.
 */
export const compileTerminalWaitRegex = (
  source: string,
): ((text: string) => boolean) | undefined => {
  if (source.length === 0 || source.length > MAX_TERMINAL_WAIT_PATTERN_LENGTH)
    return;
  const cursor: Cursor = {
    characters: [...source[Symbol.iterator]()],
    index: 0,
  };
  const expr = parseAlternation(cursor, 0);
  if (expr === undefined || cursor.index !== cursor.characters.length)
    return undefined;
  const nodes: Node[] = [{ kind: "match" }];
  const start = lowerExpr(expr, 0, nodes);
  return start === undefined
    ? undefined
    : (text: string) => runNfa(nodes, start, text);
};
