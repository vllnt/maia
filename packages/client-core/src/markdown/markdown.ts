/**
 * The Markdown an agent writes, read as plain data: headings, lists (task
 * items too), quotes, rules and paragraphs, with inline code and bold inside.
 * Nothing here is HTML: raw tags stay text, so a reply can never inject
 * markup or run code. Nested lists stay paragraphs for now.
 */

/** A run of inline text: plain (links and mentions still apply), bold, or inline code. */
export type Inline =
  | { readonly kind: "bold"; readonly text: string }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "text"; readonly text: string };

export type ListItem = {
  /** A task item (`- [ ]` or `- [x]`): true when ticked. */
  readonly checked?: boolean;
  readonly text: string;
};

export type MarkdownBlock =
  | {
      readonly items: readonly ListItem[];
      readonly kind: "list";
      readonly ordered: boolean;
      /** The number an ordered list starts at. */
      readonly start: number;
    }
  | { readonly kind: "heading"; readonly level: number; readonly text: string }
  | { readonly kind: "paragraph"; readonly text: string }
  | { readonly kind: "quote"; readonly text: string }
  | { readonly kind: "rule" }
  | {
      readonly kind: "table";
      /** The header row first; every row holds one cell per header cell. */
      readonly rows: readonly (readonly string[])[];
    };

/**
 * A heading's marks and the rest of its line. `headingTextOf` trims the rest
 * in code: one pattern for the blanks around the text and the closing `#`s
 * can split the blanks in quadratic or worse ways, so a long line hangs.
 */
const HEADING = /^(?<marks>#{1,6})[ \t](?<rest>.*)$/u;
const LEADING_BLANKS = /^[ \t]+/u;
/** The run of blanks that ends a text; the lookbehind starts it at the run's first blank, so the search stays linear. */
const TRAILING_BLANKS = /(?<![ \t])[ \t]*$/u;
/** The run of `#`s that ends a text, read the same way. */
const TRAILING_MARKS = /(?<!#)#*$/u;
/*
 * A list item's text starts at a character that is neither a blank nor a
 * line break (`.` without space and tab), so the blanks before it match one
 * way and a long line fails in linear time.
 */
const BULLET = /^[ \t]{0,3}[-*+][ \t]+(?<text>(?:[^ \t\n\r\u2028\u2029].*)?)$/u;
const ORDERED =
  /^[ \t]{0,3}(?<number>\d{1,9})[.)][ \t]+(?<text>(?:[^ \t\n\r\u2028\u2029].*)?)$/u;
const QUOTE = /^[ \t]{0,3}>[ \t]?(?<text>.*)$/u;
const RULE =
  /^[ \t]{0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/u;
const TASK = /^\[(?<mark>[ xX])\][ \t]+(?<text>.*)$/u;

const trailingStart = (text: string, run: RegExp): number =>
  run.exec(text)?.index ?? text.length;

/** A heading's text: the rest of its line without leading blanks or the optional closing blanks, `#`s and blanks. */
const headingTextOf = (rest: string): string => {
  const text = rest.replace(LEADING_BLANKS, "");
  const marksEnd = trailingStart(text, TRAILING_BLANKS);
  const marksStart = trailingStart(text.slice(0, marksEnd), TRAILING_MARKS);
  return text.slice(
    0,
    trailingStart(text.slice(0, marksStart), TRAILING_BLANKS),
  );
};

const itemOf = (text: string): ListItem => {
  const task = TASK.exec(text)?.groups;
  return task?.mark === undefined || task.text === undefined
    ? { text }
    : { checked: task.mark !== " ", text: task.text };
};

type Line =
  | { readonly kind: "blank" }
  | { readonly kind: "bullet"; readonly text: string }
  | { readonly kind: "heading"; readonly level: number; readonly text: string }
  | { readonly kind: "ordered"; readonly number: number; readonly text: string }
  | { readonly kind: "quote"; readonly text: string }
  | { readonly kind: "rule" }
  | { readonly kind: "text"; readonly text: string };

const lineOf = (line: string): Line => {
  if (line.trim() === "") return { kind: "blank" };
  if (RULE.test(line)) return { kind: "rule" };
  const heading = HEADING.exec(line)?.groups;
  if (heading?.marks !== undefined)
    return {
      kind: "heading",
      level: heading.marks.length,
      text: headingTextOf(heading.rest ?? ""),
    };
  const bullet = BULLET.exec(line)?.groups?.text;
  if (bullet !== undefined) return { kind: "bullet", text: bullet };
  const ordered = ORDERED.exec(line)?.groups;
  if (ordered?.number !== undefined)
    return {
      kind: "ordered",
      number: Number(ordered.number),
      text: ordered.text ?? "",
    };
  const quote = QUOTE.exec(line)?.groups?.text;
  if (quote !== undefined) return { kind: "quote", text: quote };
  return { kind: "text", text: line };
};

type ListLine = Extract<Line, { readonly kind: "bullet" | "ordered" }>;

/** A list item joins the list right above it when the line before was an item of the same kind; else it opens a list. */
const growList = (
  blocks: readonly MarkdownBlock[],
  line: ListLine,
  previous: Line | undefined,
): readonly MarkdownBlock[] => {
  const open = blocks.at(-1);
  const ordered = line.kind === "ordered";
  if (
    open?.kind === "list" &&
    open.ordered === ordered &&
    previous?.kind === line.kind
  )
    return [
      ...blocks.slice(0, -1),
      { ...open, items: [...open.items, itemOf(line.text)] },
    ];
  return [
    ...blocks,
    {
      items: [itemOf(line.text)],
      kind: "list",
      ordered,
      start: line.kind === "ordered" ? line.number : 1,
    },
  ];
};

/** A quote or a paragraph grows line by line while the lines run on; a blank line ends it. */
const growText = (
  blocks: readonly MarkdownBlock[],
  {
    kind,
    text,
  }: { readonly kind: "paragraph" | "quote"; readonly text: string },
  runsOn: boolean,
): readonly MarkdownBlock[] => {
  const open = blocks.at(-1);
  return runsOn && open?.kind === kind
    ? [...blocks.slice(0, -1), { kind, text: `${open.text}\n${text}` }]
    : [...blocks, { kind, text }];
};

/** Joins a run of lines of one kind into its block; a list, a quote and a paragraph grow line by line. */
const grow = (
  blocks: readonly MarkdownBlock[],
  line: Line,
  previous: Line | undefined,
): readonly MarkdownBlock[] => {
  switch (line.kind) {
    case "blank":
      return blocks;
    case "rule":
      return [...blocks, { kind: "rule" }];
    case "heading":
      return [...blocks, line];
    case "bullet":
    case "ordered":
      return growList(blocks, line, previous);
    case "quote":
      return growText(
        blocks,
        { kind: "quote", text: line.text },
        previous?.kind === "quote",
      );
    case "text":
      return growText(
        blocks,
        { kind: "paragraph", text: line.text },
        previous?.kind === "text",
      );
  }
};

/** A table row's cells: the outer pipes dropped, split at each pipe no backslash escapes. */
const cellsOf = (row: string): readonly string[] =>
  row
    .trim()
    .replace(/^\|/u, "")
    .replace(/(?<!\\)\|$/u, "")
    .split(/(?<!\\)\|/u)
    .map((cell) => cell.trim().replaceAll("\\|", "|"));

/** The most cells one table holds, its header included; the rows past it stay prose. */
const MAX_TABLE_CELLS = 1000;

/** The header's cells when `next` holds one `---`, `:--`, `--:` or `:-:` cell under each; none otherwise. */
const headerOf = (line: string, next = ""): readonly string[] => {
  const header = line.includes("|") ? cellsOf(line) : [];
  const under = next.includes("-") ? cellsOf(next) : [];
  const fits =
    header.length <= MAX_TABLE_CELLS && under.length === header.length;
  return fits && under.every((cell) => /^:?-+:?$/u.test(cell)) ? header : [];
};

/** A body row: one cell per header cell, padded or cut to fit. */
const rowOf = (line: string, width: number): readonly string[] => {
  const cells = cellsOf(line);
  return Array.from({ length: width }, (_, at) => cells[at] ?? "");
};

/**
 * A paragraph as tables and the prose around them, in one forward pass: a
 * row with pipes over a delimiter row opens a table, which takes each next
 * line holding a pipe while it has room.
 */
const tablesOf = (text: string): readonly MarkdownBlock[] => {
  const lines = text.split("\n");
  const blocks: MarkdownBlock[] = [];
  const open: { delimiter: number; rows: (readonly string[])[] } = {
    delimiter: -1,
    rows: [],
  };
  lines.forEach((line, index) => {
    if (index === open.delimiter) return;
    const last = blocks.at(-1);
    const width = last?.kind === "table" ? (open.rows[0]?.length ?? 0) : 0;
    const room = (open.rows.length + 1) * width <= MAX_TABLE_CELLS;
    if (line.includes("|") && width > 0 && room) {
      open.rows.push(rowOf(line, width));
      return;
    }
    const header = headerOf(line, lines[index + 1]);
    if (header.length > 0) {
      open.delimiter = index + 1;
      open.rows = [header];
      blocks.push({ kind: "table", rows: open.rows });
    } else if (last?.kind === "paragraph") {
      blocks[blocks.length - 1] = {
        kind: "paragraph",
        text: `${last.text}\n${line}`,
      };
    } else blocks.push({ kind: "paragraph", text: line });
  });
  return blocks;
};

/** A stretch of prose (no fenced code) as Markdown blocks, in order. */
export const markdownOf = (prose: string): readonly MarkdownBlock[] => {
  const lines = prose.split("\n").map(lineOf);
  return lines
    .reduce<readonly MarkdownBlock[]>(
      (blocks, line, index) => grow(blocks, line, lines[index - 1]),
      [],
    )
    .flatMap((block) =>
      block.kind === "paragraph" ? tablesOf(block.text) : [block],
    );
};

/** Inline code first (its content stays literal), then `**bold**` in what remains. */
const INLINE_CODE = /(`[^`\n]+`)/u;
const BOLD = /(\*\*[^*\n]+\*\*)/u;

/** A line of Markdown as plain, bold and inline-code runs, in order. */
export const inlineOf = (text: string): readonly Inline[] =>
  text.split(INLINE_CODE).flatMap((part, index): readonly Inline[] => {
    if (part === "") return [];
    if (index % 2 === 1) return [{ kind: "code", text: part.slice(1, -1) }];
    return part.split(BOLD).flatMap((piece, at): readonly Inline[] => {
      if (piece === "") return [];
      return at % 2 === 1
        ? [{ kind: "bold", text: piece.slice(2, -2) }]
        : [{ kind: "text", text: piece }];
    });
  });
