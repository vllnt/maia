import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { ConversationMessage } from "../..";

import { MessageBody } from "./body";
import { MessageFrame } from "./frame";

const MESSAGES: readonly ConversationMessage[] = [
  { id: "msg-0", kind: "person", text: "Fix it" },
  { id: "msg-1", kind: "assistant", text: "Done." },
];

const frame = (index: number) =>
  renderToStaticMarkup(
    <MessageFrame index={index} label="You" messages={MESSAGES} side="end">
      <p>body</p>
    </MessageFrame>,
  );

describe("MessageFrame", () => {
  it("is a labelled article the permalink hash names", () => {
    const html = frame(0);
    expect(html).toContain('id="m-msg-0"');
    expect(html).toContain('aria-label="You"');
    expect(html).toContain('tabindex="-1"');
  });

  it("shows the copy row and the More menu as a labelled toolbar", () => {
    const html = frame(1);
    expect(html).toContain('role="toolbar"');
    expect(html).toContain("data-message-bar");
    expect(html).toContain('aria-label="Copy message"');
    expect(html).toContain('aria-label="Copy prompt"');
    expect(html).toContain('aria-label="Copy link to message"');
    expect(html).toContain('aria-label="More message actions"');
  });
});

describe("MessageBody", () => {
  const body = (text: string, files: readonly string[] = []) =>
    renderToStaticMarkup(
      <MessageBody
        context={{
          files,
          onOpenFile: () => {
            // Opening is the caller's.
          },
        }}
        text={text}
      />,
    );

  it("puts a fenced block in a box with its language and a copy button", () => {
    const html = body("Run:\n```sh\npnpm test\n```");
    expect(html).toContain("<pre");
    expect(html).toContain("pnpm test");
    expect(html).toContain(">sh<");
    expect(html).toContain('aria-label="Copy code"');
  });

  it("shows agent-written code as text, never as markup, whatever its language says", () => {
    const html = body(
      '```html"><img src=x onerror=alert(1)>\n<script>alert(1)</script>\n```',
    );
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("runs an html block in the sandboxed frame, and never puts its markup in the page", () => {
    const html = body(
      "Here:\n```html\n<script>alert(1)</script><p>hi</p>\n```",
    );
    expect(html).toContain('aria-label="HTML preview"');
    expect(html).toMatch(/<iframe[^>]* sandbox="allow-scripts"/u);
    expect(html).toMatch(/<iframe[^>]* src="\/html-preview\/frame\.html"/u);
    expect(html).not.toContain("srcdoc");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("alert(1)");
  });

  it("offers a block that only looks like HTML with its source first, running nothing", () => {
    const html = body("```\n<!doctype html>\n<script>alert(1)</script>\n```");
    expect(html).toContain('aria-label="HTML preview"');
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("<script>");
    expect(html).toContain("alert");
  });

  it("links a URL to a new tab", () => {
    const html = body("See https://example.com.");
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it("makes a listed file a button and leaves an unlisted one as text", () => {
    const html = body("Edit src/a.ts:4 and src/b.ts", ["src/a.ts"]);
    expect(html).toContain(
      'aria-label="Open src/a.ts at line 4 in the right panel"',
    );
    expect(html).not.toContain("Open src/b.ts");
  });
});
