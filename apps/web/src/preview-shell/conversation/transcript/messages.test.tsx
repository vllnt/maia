import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SAMPLE_DIRECTORY } from "../../testing/directory";
import { PREVIEW_DATA } from "../../testing/workspace";
import { mentionSourceOf } from "../multiplayer";

import {
  AssistantMessage,
  notSentText,
  PersonMessage,
  ReceiptLine,
  ToolMessage,
} from "./messages";

const SOURCE = mentionSourceOf(PREVIEW_DATA, "pantry", SAMPLE_DIRECTORY);

const person = (text: string, authorId?: string) =>
  renderToStaticMarkup(
    <PersonMessage
      mentions={SOURCE}
      message={{
        ...(authorId === undefined ? {} : { authorId }),
        id: "m",
        kind: "person",
        text,
      }}
    />,
  );

const assistant = (text: string, agentId?: string) =>
  renderToStaticMarkup(
    <AssistantMessage
      mentions={SOURCE}
      message={{
        ...(agentId === undefined ? {} : { agentId }),
        id: "m",
        kind: "assistant",
        text,
      }}
    />,
  );

describe("PersonMessage", () => {
  it("shows the viewer's own message as a right-aligned bubble with no author line", () => {
    const html = person("Ship it.", "person-alex");
    expect(html).toContain("items-end");
    expect(html).not.toContain("Alex Rivera");
  });

  it("treats a message with no author as the viewer's", () => {
    expect(person("Ship it.")).toContain("items-end");
  });

  it("shows another person's message under their avatar and name", () => {
    const html = person("Looks good.", "person-sam");
    expect(html).toContain("Sam Okafor");
    expect(html).toContain("items-start");
    expect(html).not.toContain("items-end");
  });

  it("renders a mention of something out of reach as Restricted", () => {
    const html = person("See ~Payroll.", "person-noor");
    expect(html).toContain("Restricted");
    expect(html).not.toContain("Payroll");
  });
});

describe("AssistantMessage", () => {
  it("shows the Agent's face beside the reply when the message names the Agent", () => {
    const plain = assistant("Done.");
    const named = assistant("Done.", "manager-pantry");
    expect(named).not.toBe(plain);
    expect(named).toContain("items-start");
  });

  it("keeps the reply plain for an unknown Agent", () => {
    expect(assistant("Done.", "nobody")).toBe(assistant("Done."));
  });

  it("turns a Session mention into a link to it", () => {
    const html = assistant("Started #Fix the sync retry on slow networks.");
    expect(html).toContain("<a ");
    expect(html).toContain("Session: Fix the sync retry on slow networks");
  });
});

describe("ReceiptLine", () => {
  it("is a quiet status line between two rules", () => {
    const html = renderToStaticMarkup(
      <ReceiptLine text="Moved from A to B by AR" />,
    );
    expect(html).toContain('role="status"');
    expect(html).toContain("Moved from A to B by AR");
  });
});

const retry = () => {
  // The markup alone is under test: nothing happens on a press.
};

describe("a message this page sent", () => {
  it("shows Sending… until the Node takes it", () => {
    const html = renderToStaticMarkup(
      <PersonMessage
        message={{
          delivery: { status: "sending" },
          id: "o",
          kind: "person",
          text: "Fix it",
        }}
      />,
    );
    expect(html).toContain("Sending…");
    expect(html).not.toContain("Retry");
  });

  it("shows Resuming… while the Node resumes its Session, never an error", () => {
    const html = renderToStaticMarkup(
      <PersonMessage
        message={{
          delivery: { status: "resuming" },
          id: "o",
          kind: "person",
          text: "Fix it",
        }}
      />,
    );
    expect(html).toContain("Resuming…");
    expect(html).toContain('role="status"');
    expect(html).not.toContain("Not sent");
  });

  it("shows Not sent with the Node's words and a Retry when refused", () => {
    const html = renderToStaticMarkup(
      <PersonMessage
        message={{
          delivery: { status: "failed", text: "The Node is busy." },
          id: "o",
          kind: "person",
          text: "Fix it",
        }}
        onRetry={retry}
      />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("Not sent: The Node is busy.");
    expect(html).toContain(">Retry<");
  });

  it("says the text is back in the box, and never calls a message the Node did not answer not sent", () => {
    expect(
      notSentText({
        restored: true,
        status: "failed",
        text: "The Node is busy.",
      }),
    ).toBe("Not sent: The Node is busy. Your text is back in the box.");
    expect(
      notSentText({
        restored: true,
        status: "failed",
        text: "The Node did not answer, so the change may have been made.",
        unanswered: true,
      }),
    ).toBe("No answer from the Node. Your text is back in the box.");
    expect(notSentText({ status: "failed", text: "" })).toBe("Not sent.");
  });
});

describe("ToolMessage", () => {
  it("shows a tool call by name with its output, and says when the Node cut it short", () => {
    const html = renderToStaticMarkup(
      <ToolMessage
        message={{
          id: "t",
          kind: "tool",
          name: "read_file",
          output: "export const a = 1;",
          truncated: true,
        }}
      />,
    );
    expect(html).toContain("read_file");
    expect(html).toContain("The Node cut this message short.");
    expect(html).not.toContain("<iframe");
  });

  it("offers each HTML block its output fences as a preview that starts on its source, running nothing", () => {
    const html = renderToStaticMarkup(
      <ToolMessage
        message={{
          id: "t",
          kind: "tool",
          name: "write_file",
          output:
            "wrote page.html\n```html\n<p>one</p><script>alert(1)</script>\n```\n```ts\nconst a = 1;\n```",
          truncated: false,
        }}
      />,
    );
    expect(html.match(/aria-label="HTML preview"/gu)).toHaveLength(1);
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("<script>");
    expect(html).toContain("alert");
  });
});

describe("PersonMessage attached files (HTML-ATTACH)", () => {
  const page = {
    mediaType: "text/html",
    name: "chart.html",
    sha256: "a".repeat(64),
  } as const;
  const drawing = {
    mediaType: "image/svg+xml",
    name: "chart.svg",
    sha256: "b".repeat(64),
  } as const;
  const withFiles = (read?: Parameters<typeof PersonMessage>[0]["readFile"]) =>
    renderToStaticMarkup(
      <PersonMessage
        message={{
          files: [page, drawing],
          id: "m",
          kind: "person",
          text: "See",
        }}
        {...(read === undefined ? {} : { readFile: read })}
      />,
    );

  it("names each file and reads it by its digest while it loads", () => {
    const asked: string[] = [];
    const html = withFiles((sha256) => {
      asked.push(sha256);
    });
    expect(html).toContain("chart.html");
    expect(html).toContain("chart.svg");
    expect(html).toContain("Loading…");
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("<img");
  });

  it("shows only the names where nothing reads the files", () => {
    const html = withFiles();
    expect(html).toContain("chart.svg");
    expect(html).not.toContain("Loading…");
  });
});
