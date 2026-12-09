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

/** An opening fence line: three or more backticks and an optional info word; the fence reads nothing else on that line. */
const OPENING = /^(?<ticks>`{3,})[ \t]*(?<info>[^\s`]*)/u;
/** A closing fence line: three or more backticks and trailing blanks, up to a line break or the end. */
const CLOSING = /^(?<ticks>`{3,})[ \t]*(?=[\r\u2028\u2029]|$)/u;

type Line = {
  readonly at: number;
  /** The closing fence this line holds: its backticks and its length. */
  readonly closing?: { readonly length: number; readonly ticks: number };
  readonly text: string;
};

type Fence = {
  readonly at: number;
  readonly body: string;
  readonly end: number;
  readonly info: string;
};

type Open = {
  readonly at: number;
  readonly bodyAt: number;
  readonly info: string;
  readonly ticks: number;
};

const linesOf = (text: string): readonly Line[] =>
  text.split("\n").reduce<Line[]>((lines, line) => {
    const previous = lines.at(-1);
    const closing = CLOSING.exec(line);
    lines.push({
      at: previous === undefined ? 0 : previous.at + previous.text.length + 1,
      text: line,
      ...(closing === null
        ? {}
        : {
            closing: {
              length: closing[0].length,
              ticks: closing.groups?.ticks?.length ?? 0,
            },
          }),
    });
    return lines;
  }, []);

/** The most backticks of any closing line at or after each line. */
const reachableOf = (lines: readonly Line[]): readonly number[] => {
  const reachable: number[] = [];
  lines.reduceRight((most, line, index) => {
    const next = Math.max(most, line.closing?.ticks ?? 0);
    reachable[index] = next;
    return next;
  }, 0);
  return reachable;
};

/** The fence a line opens: it needs a line break after it and a later closing line with no fewer backticks. */
const openingOf = (
  lines: readonly Line[],
  reachable: readonly number[],
  index: number,
): Open | undefined => {
  const line = lines[index];
  const next = lines[index + 1];
  if (line === undefined || next === undefined) return;
  const opening = OPENING.exec(line.text);
  const ticks = opening?.groups?.ticks?.length ?? 0;
  if (opening === null) return;
  if ((reachable[index + 1] ?? 0) < ticks) return;
  return {
    at: line.at,
    bodyAt: next.at,
    info: opening.groups?.info ?? "",
    ticks,
  };
};

/**
 * Every closed fence, in order, read line by line in linear time. A fence
 * opens on a line that starts with three or more backticks and closes on the
 * first later closing line with no fewer backticks; other fences stay prose.
 */
const fencesOf = (text: string): readonly Fence[] => {
  const lines = linesOf(text);
  const reachable = reachableOf(lines);
  const fences: Fence[] = [];
  lines.reduce<{ readonly open?: Open }>(({ open }, line, index) => {
    if (open === undefined) {
      const opened = openingOf(lines, reachable, index);
      return opened === undefined ? {} : { open: opened };
    }
    if ((line.closing?.ticks ?? 0) < open.ticks) return { open };
    fences.push({
      at: open.at,
      body: text.slice(open.bodyAt, Math.max(open.bodyAt, line.at - 1)),
      end: line.at + (line.closing?.length ?? 0),
      info: open.info,
    });
    return {};
  }, {});
  return fences;
};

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
  const fences = fencesOf(text);
  return [
    ...fences.flatMap((fence, index): readonly Block[] => [
      ...proseOf(fences[index - 1]?.end ?? 0, fence.at),
      {
        at: fence.at,
        code: fence.body,
        kind: "code",
        ...(fence.info === "" ? {} : { language: fence.info }),
      },
    ]),
    ...proseOf(fences.at(-1)?.end ?? 0),
  ];
};

/** The code of every fenced block, in order. */
export const codeBlocksOf = (text: string): readonly string[] =>
  blocksOf(text).flatMap((block) =>
    block.kind === "code" ? [block.code] : [],
  );
