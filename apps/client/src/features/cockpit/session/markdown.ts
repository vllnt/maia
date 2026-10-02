/**
 * A small Markdown subset for agent messages, parsed into plain data that
 * renders as text nodes: fenced code, headings, list items and
 * paragraphs, with inline code and strong spans. Nothing becomes HTML, so
 * markup, links and images in a message show as their literal text.
 */
export type InlineSpan = {
  readonly code?: true;
  readonly strong?: true;
  readonly text: string;
};

export type MarkdownBlock =
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "heading"; readonly spans: readonly InlineSpan[] }
  | {
      readonly kind: "item";
      readonly marker: string;
      readonly spans: readonly InlineSpan[];
    }
  | { readonly kind: "paragraph"; readonly spans: readonly InlineSpan[] };

/** The longest message a view parses; longer text stays one plain block. */
const MAX_PARSED_CHARACTERS = 64 * 1024;
const FENCE = /^\s*```/u;
const HEADING = /^#{1,6}\s+(.*)$/u;
const ITEM = /^\s*([-*]|\d{1,3}[.)])\s+(.*)$/u;
const INLINE = /(`[^`\n]+`|\*\*[^*\n]+\*\*)/u;

/** Inline code and strong spans; every other character stays literal. */
export const inlineSpans = (text: string): readonly InlineSpan[] =>
  text
    .split(INLINE)
    .filter((part) => part !== "")
    .map((part): InlineSpan => {
      if (part.length > 2 && part.startsWith("`") && part.endsWith("`"))
        return { code: true, text: part.slice(1, -1) };
      if (part.length > 4 && part.startsWith("**") && part.endsWith("**"))
        return { strong: true, text: part.slice(2, -2) };
      return { text: part };
    });

type Builder = {
  readonly blocks: MarkdownBlock[];
  code?: string[];
  paragraph?: string[];
};

const flushParagraph = (builder: Builder) => {
  if (builder.paragraph === undefined) return;
  builder.blocks.push({
    kind: "paragraph",
    spans: inlineSpans(builder.paragraph.join("\n")),
  });
  builder.paragraph = undefined;
};

const lineBlock = (line: string): MarkdownBlock | undefined => {
  const heading = HEADING.exec(line);
  if (heading !== null)
    return { kind: "heading", spans: inlineSpans(heading[1] ?? "") };
  const item = ITEM.exec(line);
  if (item !== null)
    return {
      kind: "item",
      marker: item[1] ?? "-",
      spans: inlineSpans(item[2] ?? ""),
    };
  return undefined;
};

const addLine = (builder: Builder, line: string) => {
  if (builder.code !== undefined) {
    if (FENCE.test(line)) {
      builder.blocks.push({ kind: "code", text: builder.code.join("\n") });
      builder.code = undefined;
    } else builder.code.push(line);
    return;
  }
  if (FENCE.test(line)) {
    flushParagraph(builder);
    builder.code = [];
    return;
  }
  if (line.trim() === "") {
    flushParagraph(builder);
    return;
  }
  const block = lineBlock(line);
  if (block === undefined) {
    builder.paragraph = [...(builder.paragraph ?? []), line];
    return;
  }
  flushParagraph(builder);
  builder.blocks.push(block);
};

/** Parses a message into blocks; an unclosed fence runs to the end. */
export const markdownBlocks = (text: string): readonly MarkdownBlock[] => {
  if (text.length > MAX_PARSED_CHARACTERS)
    return [{ kind: "paragraph", spans: [{ text }] }];
  const builder: Builder = { blocks: [] };
  text.split(/\r?\n/u).forEach((line) => {
    addLine(builder, line);
  });
  if (builder.code !== undefined)
    builder.blocks.push({ kind: "code", text: builder.code.join("\n") });
  flushParagraph(builder);
  return builder.blocks;
};
