/**
 * The Markdown an agent writes, read as plain data: headings, lists (task
 * items too), quotes, rules and paragraphs, with inline code and bold inside.
 * Nothing here is HTML: raw tags stay text, so a reply can never inject
 * markup or run code. Tables and nested lists stay paragraphs for now.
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
  | { readonly kind: "rule" };

const HEADING = /^(?<marks>#{1,6})[ \t]+(?<text>.*?)[ \t]*#*[ \t]*$/u;
const BULLET = /^[ \t]{0,3}[-*+][ \t]+(?<text>.*)$/u;
const ORDERED = /^[ \t]{0,3}(?<number>\d{1,9})[.)][ \t]+(?<text>.*)$/u;
const QUOTE = /^[ \t]{0,3}>[ \t]?(?<text>.*)$/u;
const RULE =
  /^[ \t]{0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/u;
const TASK = /^\[(?<mark>[ xX])\][ \t]+(?<text>.*)$/u;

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
      text: heading.text ?? "",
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

/** A stretch of prose (no fenced code) as Markdown blocks, in order. */
export const markdownOf = (prose: string): readonly MarkdownBlock[] => {
  const lines = prose.split("\n").map(lineOf);
  return lines.reduce<readonly MarkdownBlock[]>(
    (blocks, line, index) => grow(blocks, line, lines[index - 1]),
    [],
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
