import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MarkdownText } from "./text.js";

const render = (markdown: string) =>
  renderToStaticMarkup(<MarkdownText markdown={markdown} />);

describe("a must-read text as Markdown (PANEL-INBOX-MD)", () => {
  it("renders headings, lists, bold, inline code and bare links, and keeps raw tags as text", () => {
    const html = render(
      "# Title\n\n- a\n\n**b** `c` https://example.com\n\n<script>x</script> [l](javascript:x)",
    );
    expect(html).toContain(">Title</h3>");
    expect(html).toContain("<li>a</li>");
    expect(html).toContain("<strong>b</strong>");
    expect(html).toContain("<code>c</code>");
    expect(html).toContain(
      '<a href="https://example.com" rel="noreferrer noopener" target="_blank">',
    );
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(html).not.toContain('href="javascript:');
  });

  it("renders a fence as code, a task item with a disabled box, an ordered list from its start and a quote", () => {
    const html = render(
      "```ts\nconst a = 1;\n```\n\n- [x] done\n\n3. three\n\n> said",
    );
    expect(html).toContain("<pre><code>const a = 1;</code></pre>");
    expect(html).toContain(
      '<input aria-label="Done" disabled="" readOnly="" type="checkbox" checked=""/>done',
    );
    expect(html).toContain('<ol start="3"><li>three</li></ol>');
    expect(html).toContain("<blockquote>said</blockquote>");
  });

  it("renders a table with column headers and inline Markdown in its cells", () => {
    const html = render(
      "| Step | Owner |\n| --- | --- |\n| **ship** | <b>x</b> |",
    );
    expect(html).toContain(
      '<table><tbody><tr><th scope="col">Step</th><th scope="col">Owner</th></tr>',
    );
    expect(html).toContain(
      "<tr><td><strong>ship</strong></td><td>&lt;b&gt;x&lt;/b&gt;</td></tr>",
    );
  });

  it("leaves the punctuation that ends a sentence out of a link", () => {
    expect(render("See https://example.com/a.")).toContain(
      '<a href="https://example.com/a" rel="noreferrer noopener" target="_blank">https://example.com/a</a>.',
    );
  });
});
