/** A message part: prose, or a fenced code block with the language its fence names. */
export type Block =
  | {
      readonly at: number;
      readonly code: string;
      readonly kind: "code";
      /** The fence's info word (```ts); absent when the fence names none. */
      readonly language?: string;
    }
  | { readonly at: number; readonly kind: "prose"; readonly text: string };

/** A fence at the start of a line: three or more backticks, an optional info word, the body, the same fence closing. */
const FENCE =
  /^(?<fence>`{3,})[ \t]*(?<info>[^\s`]*)[^\n]*\n(?<body>[\s\S]*?)\n?^\k<fence>`*[ \t]*$/gmu;

/** Drops the one newline a fence leaves around it, so prose does not grow blank lines. */
const trimFenceEdges = (text: string) =>
  text.replace(/^\n/u, "").replace(/\n$/u, "");

/**
 * Splits a message into prose and fenced code blocks. An unclosed fence stays
 * prose (a reply still streaming): a block appears once its fence closes.
 */
export const blocksOf = (text: string): readonly Block[] => {
  const proseOf = (at: number, end?: number): readonly Block[] => {
    const prose = trimFenceEdges(text.slice(at, end));
    return prose === "" ? [] : [{ at, kind: "prose", text: prose }];
  };
  const { at, blocks } = [...text.matchAll(FENCE)].reduce<{
    readonly at: number;
    readonly blocks: readonly Block[];
  }>(
    (cursor, match) => {
      const info = match.groups?.info ?? "";
      const code: Block = {
        at: match.index,
        code: match.groups?.body ?? "",
        kind: "code",
        ...(info === "" ? {} : { language: info }),
      };
      return {
        at: match.index + match[0].length,
        blocks: [...cursor.blocks, ...proseOf(cursor.at, match.index), code],
      };
    },
    { at: 0, blocks: [] },
  );
  return [...blocks, ...proseOf(at)];
};

/** The code of every fenced block, in order. */
export const codeBlocksOf = (text: string): readonly string[] =>
  blocksOf(text).flatMap((block) =>
    block.kind === "code" ? [block.code] : [],
  );
