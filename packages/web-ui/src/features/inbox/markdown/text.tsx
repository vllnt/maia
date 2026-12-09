import {
  blocksOf,
  inlineOf,
  type MarkdownBlock,
  markdownOf,
} from "@maiaos/client-core/markdown";

/** A bare `http(s)` URL; the punctuation that ends a sentence stays outside it. */
const URL_PATTERN = /(https?:\/\/[^\s<>"`]+)/u;
const TRAILING = /[.,;:!?'")\]}]+$/u;

/** Plain text with each bare URL as a link that opens a new tab. */
const Linked = ({ text }: { readonly text: string }) =>
  text.split(URL_PATTERN).flatMap((part, index) => {
    if (index % 2 === 0) return [part];
    const href = part.replace(TRAILING, "");
    return [
      <a href={href} key={index} rel="noreferrer noopener" target="_blank">
        {href}
      </a>,
      part.slice(href.length),
    ];
  });

/** One line: inline code stays literal, bold and plain text get their links. */
const Inline = ({ text }: { readonly text: string }) =>
  inlineOf(text).map((run, index) => {
    switch (run.kind) {
      case "bold":
        return (
          <strong key={index}>
            <Linked text={run.text} />
          </strong>
        );
      case "code":
        return <code key={index}>{run.text}</code>;
      case "text":
        return <Linked key={index} text={run.text} />;
    }
  });

/** The detail's title is the `h2`, so a text's headings start at `h3`. */
const HEADING_TAGS = ["h3", "h4", "h5", "h6"] as const;

const Block = ({ block }: { readonly block: MarkdownBlock }) => {
  switch (block.kind) {
    case "heading": {
      const Tag = HEADING_TAGS[block.level - 1] ?? "h6";
      return (
        <Tag>
          <Inline text={block.text} />
        </Tag>
      );
    }
    case "list": {
      const items = block.items.map((item, index) => (
        <li key={index}>
          {item.checked === undefined ? null : (
            <input
              aria-label={item.checked ? "Done" : "Not done"}
              checked={item.checked}
              disabled
              readOnly
              type="checkbox"
            />
          )}
          <Inline text={item.text} />
        </li>
      ));
      return block.ordered ? (
        <ol start={block.start}>{items}</ol>
      ) : (
        <ul>{items}</ul>
      );
    }
    case "paragraph":
      return (
        <p>
          <Inline text={block.text} />
        </p>
      );
    case "quote":
      return (
        <blockquote>
          <Inline text={block.text} />
        </blockquote>
      );
    case "rule":
      return <hr />;
    case "table":
      return (
        <table>
          <tbody>
            {[block.header, ...block.rows].map((row, at) => (
              <tr key={at}>
                {row.map((cell, index) =>
                  at === 0 ? (
                    <th key={index} scope="col">
                      <Inline text={cell} />
                    </th>
                  ) : (
                    <td key={index}>
                      <Inline text={cell} />
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      );
  }
};

/**
 * A must-read's Markdown, read by the parser the web app uses: headings,
 * lists, quotes, fences, bold, inline code and bare links. No part becomes
 * HTML: raw tags stay text, and links come from bare `http(s)` URLs alone.
 */
export const MarkdownText = ({ markdown }: { readonly markdown: string }) => (
  <div className="inbox-request inbox-text inbox-markdown">
    {blocksOf(markdown).flatMap((block) =>
      block.kind === "code"
        ? [
            <pre key={block.at}>
              <code>{block.code}</code>
            </pre>,
          ]
        : markdownOf(block.text).map((part, index) => (
            <Block block={part} key={`${String(block.at)}:${String(index)}`} />
          )),
    )}
  </div>
);
