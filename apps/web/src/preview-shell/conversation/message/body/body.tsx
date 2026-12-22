"use client";

import {
  type Block as MessageBlock,
  blocksOf,
  inlineOf,
  type ListItem,
  type MarkdownBlock,
  markdownOf,
} from "@maiaos/client-core/markdown";
import { CodeBlock } from "@vllnt/ui";

import { HtmlPreview, previewsAsHtml } from "../../../../html-preview";

import { type LinkContext, LinkedText } from "./linked-text";

const TEXT =
  "m-0 break-words text-[length:var(--shell-fs-body)] leading-[var(--shell-lh-body)] text-[oklch(var(--shell-text-primary))]";

const CODE_PILL =
  "rounded-[var(--radius-control)] bg-[oklch(var(--shell-bubble-bg))] px-1 py-px font-mono text-[0.9em]";

const CELL =
  "border-b border-[oklch(var(--shell-divider))] px-2 py-1 align-top first:pl-0";
/** A table's first row heads its columns. */
const SCOPE = ["col"] as const;

const HEADINGS: Readonly<Record<number, string>> = {
  1: "text-lg",
  2: "text-base",
};

/** One line of Markdown: inline code as a pill, bold as bold, the rest with its links. */
const Inline = ({
  context,
  text,
}: {
  readonly context: LinkContext;
  readonly text: string;
}) =>
  inlineOf(text).map((run, index) => {
    if (run.kind === "code")
      return (
        <code className={CODE_PILL} key={index}>
          {run.text}
        </code>
      );
    const linked = <LinkedText context={context} text={run.text} />;
    return run.kind === "bold" ? (
      <strong className="font-[var(--shell-fw-semibold)]" key={index}>
        {linked}
      </strong>
    ) : (
      <span key={index}>{linked}</span>
    );
  });

const Item = ({
  context,
  item,
}: {
  readonly context: LinkContext;
  readonly item: ListItem;
}) => (
  <li className={item.checked === undefined ? "" : "list-none"}>
    {item.checked === undefined ? null : (
      <input
        aria-label={item.checked ? "Done" : "Not done"}
        checked={item.checked}
        className="mr-1.5 align-middle"
        disabled
        readOnly
        type="checkbox"
      />
    )}
    <Inline context={context} text={item.text} />
  </li>
);

/** A Markdown table: it scrolls sideways inside its block, so the page never does. */
const Table = ({
  block,
  context,
}: {
  readonly block: Extract<MarkdownBlock, { kind: "table" }>;
  readonly context: LinkContext;
}) => (
  <div className="max-w-full overflow-x-auto">
    <table className="w-full border-collapse text-left [&_th]:font-[var(--shell-fw-semibold)]">
      <tbody>
        {block.rows.map((row, at) => (
          <tr key={at}>
            {row.map((cell, index) => {
              const Cell = at === 0 ? "th" : "td";
              return (
                <Cell className={CELL} key={index} scope={SCOPE[at]}>
                  <Inline context={context} text={cell} />
                </Cell>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

/** One Markdown block, with the shell's type scale. */
const Block = ({
  block,
  context,
}: {
  readonly block: MarkdownBlock;
  readonly context: LinkContext;
}) => {
  switch (block.kind) {
    case "heading": {
      const Tag = `h${String(Math.min(block.level + 2, 6))}` as "h3";
      return (
        <Tag
          className={`m-0 font-[var(--shell-fw-semibold)] ${HEADINGS[block.level] ?? ""}`}
        >
          <Inline context={context} text={block.text} />
        </Tag>
      );
    }
    case "list": {
      const items = block.items.map((item, index) => (
        <Item context={context} item={item} key={index} />
      ));
      return block.ordered ? (
        <ol className="m-0 list-decimal pl-6" start={block.start}>
          {items}
        </ol>
      ) : (
        <ul className="m-0 list-disc pl-6">{items}</ul>
      );
    }
    case "paragraph":
      return (
        <p className="m-0 whitespace-pre-wrap">
          <Inline context={context} text={block.text} />
        </p>
      );
    case "quote":
      return (
        <blockquote className="m-0 whitespace-pre-wrap border-l-2 border-[oklch(var(--shell-divider))] pl-3 text-[oklch(var(--shell-text-secondary))]">
          <Inline context={context} text={block.text} />
        </blockquote>
      );
    case "rule":
      return <hr className="my-1 border-[oklch(var(--shell-divider))]" />;
    case "table":
      return <Table block={block} context={context} />;
  }
};

/**
 * A fenced block: HTML as a preview that runs once a person opens it,
 * anything else in the UI package's code block (highlighting, language,
 * copy).
 */
const Fenced = ({
  block,
  previews,
}: {
  readonly block: Extract<MessageBlock, { kind: "code" }>;
  readonly previews: boolean;
}) =>
  previews && previewsAsHtml(block.language, block.code) ? (
    <HtmlPreview html={block.code} />
  ) : (
    <CodeBlock
      className="my-0 max-w-full max-md:[&_pre]:!text-xs max-md:[&_code]:!text-xs max-md:[&_pre]:!leading-[1.1875rem] max-md:[&_code]:!leading-[1.1875rem]"
      language={block.language ?? "text"}
      showLanguage
    >
      {block.code}
    </CodeBlock>
  );

/**
 * Whether a tool's output fences an HTML block, which shows a preview. Like
 * every preview, each starts on its source and runs once a person opens the
 * page, so reading a transcript runs none of it.
 */
export const hasHtmlPreview = (text: string): boolean =>
  blocksOf(text).some(
    (block) =>
      block.kind === "code" && previewsAsHtml(block.language, block.code),
  );

/** The previews `hasHtmlPreview` finds, each under its source. */
export const HtmlPreviews = ({ text }: { readonly text: string }) =>
  blocksOf(text).flatMap((block) =>
    block.kind === "code" && previewsAsHtml(block.language, block.code)
      ? [<HtmlPreview html={block.code} key={block.at} />]
      : [],
  );

/**
 * A message's text as Markdown: headings, lists, quotes and paragraphs with
 * inline code, bold and links, and each fenced block as `Fenced` shows it.
 * HTML outside a fence stays text. `className` adds the bubble or the width;
 * `previews={false}` shows fenced HTML as code too, so nothing can run.
 */
export const MessageBody = ({
  className = "",
  context,
  previews = true,
  text,
}: {
  readonly className?: string;
  readonly context: LinkContext;
  readonly previews?: boolean;
  readonly text: string;
}) => (
  <div
    className={`${TEXT} flex flex-col gap-y-2 ${className}`}
    data-history-text=""
  >
    {blocksOf(text).flatMap((block) =>
      block.kind === "code"
        ? [<Fenced block={block} key={block.at} previews={previews} />]
        : markdownOf(block.text).map((part, index) => (
            <Block
              block={part}
              context={context}
              key={`${String(block.at)}:${String(index)}`}
            />
          )),
    )}
  </div>
);
