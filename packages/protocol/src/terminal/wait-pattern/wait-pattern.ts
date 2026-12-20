import { type Compiler, lowerExpr, runNfa } from "./nfa.js";
import { type Cursor, parseAlternation } from "./parser.js";
import { MAX_TERMINAL_WAIT_PATTERN_LENGTH } from "./policy.js";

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
  const compiler: Compiler = { nodes: [{ kind: "match" }], steps: 0 };
  const start = lowerExpr(expr, 0, compiler);
  return start === undefined
    ? undefined
    : (text: string) => runNfa(compiler.nodes, start, text);
};
