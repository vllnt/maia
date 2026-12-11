import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SAMPLE_DIRECTORY } from "../../testing/directory";
import { PREVIEW_DATA } from "../../testing/workspace";
import { mentionSourceOf } from "../multiplayer";

import { Composer } from "./composer";
import { TargetChip } from "./target";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const NO_REACH = { command: false, goal: false, panel: false };
const BOTH = { command: true, goal: true, panel: true };

const markup = (
  draft: string,
  reach = BOTH,
  extra: { turn?: "idle" | "working" } = {},
) =>
  renderToStaticMarkup(
    <Composer
      draft={draft}
      onDraftChange={ignore}
      onSend={ignore}
      reach={reach}
      turn={{ kind: extra.turn ?? "idle" }}
    />,
  );

/** Whether a phone shows the box one line high for `draft`. */
const compact = (draft: string) => markup(draft).includes("data-compact");

describe("Composer field", () => {
  it("sizes an empty field by its placeholder, which wraps on a phone", () => {
    expect(markup("")).toMatch(
      /aria-hidden="true"[^>]*>Ask a question or start a task\.\.\. </u,
    );
    expect(markup("hi")).toMatch(/aria-hidden="true"[^>]*>hi </u);
  });

  it("keeps a phone's box one line high up to 24 columns, a wide glyph counting two", () => {
    expect(compact("")).toBe(true);
    expect(compact("a".repeat(24))).toBe(true);
    expect(compact("a".repeat(25))).toBe(false);
    expect(compact("short\nline")).toBe(false);
    expect(compact("漢".repeat(12))).toBe(true);
    expect(compact("漢".repeat(13))).toBe(false);
  });

  it("gives a decline's prompt its own row on a phone, so it reads whole", () => {
    const html = renderToStaticMarkup(
      <Composer
        declining
        draft=""
        onDraftChange={ignore}
        onSend={ignore}
        reach={BOTH}
        turn={{ kind: "idle" }}
      />,
    );
    expect(html).not.toContain("data-compact");
    expect(html).toMatch(
      /aria-hidden="true"[^>]*>Send feedback to decline this request </u,
    );
  });
});

describe("Composer commands", () => {
  it("opens the command menu on a slash and names it from the field", () => {
    const html = markup("/");
    expect(html).toContain('role="listbox"');
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toMatch(/aria-activedescendant="[^"]*-new"/u);
  });

  it("filters the menu as the name grows and closes it after a space", () => {
    expect(markup("/set")).toContain("/settings");
    expect(markup("/set")).not.toContain("/goal");
    expect(markup("/goal fix")).not.toContain('role="listbox"');
  });

  it("keeps the menu closed for plain text", () => {
    const html = markup("hello");
    expect(html).not.toContain('role="listbox"');
    expect(html).toContain('aria-expanded="false"');
  });

  it("types a slash as plain text when no command is in reach", () => {
    const html = markup("/", NO_REACH);
    expect(html).not.toContain('role="listbox"');
    expect(html).not.toContain('role="combobox"');
  });

  it("holds the send button while a command still needs its text", () => {
    const html = markup("/task");
    expect(html).toContain("Add the title after /task");
    expect(html).toMatch(/aria-label="Send message"[^>]*disabled=""/u);
    expect(markup("/task ship v1")).not.toContain("Add the title after");
  });

  it("offers only Send with a draft while a turn runs and keeps the queue or steer switch", () => {
    const html = renderToStaticMarkup(
      <Composer
        draft="Then the week view"
        onDraftChange={ignore}
        onSend={ignore}
        onStop={ignore}
        onToggleMode={ignore}
        reach={BOTH}
        turn={{ kind: "working" }}
      />,
    );
    expect(html).not.toContain('aria-label="Stop"');
    expect(html).toContain('aria-label="Send message"');
    expect(html).toContain(">Queue<");
    expect(html).toContain("Enter queues your message");
  });

  it("shows no Stop where nothing can stop the turn", () => {
    expect(markup("", BOTH, { turn: "working" })).not.toContain(
      'aria-label="Stop"',
    );
  });
});

describe("Composer with no room on the Node", () => {
  const SENTENCE = "Disk free 3% is below the 5% a new Session needs.";
  const withRefusal = (reason?: string) =>
    renderToStaticMarkup(
      <Composer
        draft="Start the week view"
        onDraftChange={ignore}
        onSend={ignore}
        reach={BOTH}
        refusal={{
          onRetry: ignore,
          ...(reason === undefined ? {} : { reason }),
          text: "This machine cannot start a Session with that executor now.",
        }}
        turn={{ kind: "idle" }}
      />,
    );

  it("says why before the send, puts the Node's sentence under it, and holds Send", () => {
    const html = withRefusal(SENTENCE);
    expect(html).toContain('role="alert"');
    expect(html).toContain(
      "This machine cannot start a Session with that executor now.",
    );
    expect(html).toContain(">Try again<");
    expect(html.indexOf("Try again")).toBeLessThan(html.indexOf(SENTENCE));
    expect(html).toMatch(/aria-label="Send message"[^>]*disabled=""/u);
  });

  it("shows the plain words alone when the Node gave no sentence, and Send once it has room", () => {
    expect(withRefusal()).not.toContain(SENTENCE);
    expect(markup("Start the week view")).not.toMatch(
      /aria-label="Send message"[^>]*disabled=""/u,
    );
  });
});

describe("TargetChip", () => {
  const options = [
    { id: "a", label: "Pantry manager" },
    { id: "b", label: "Harbor manager" },
  ];

  it("reads as text without a handler or a second option", () => {
    expect(renderToStaticMarkup(<TargetChip label="Pantry manager" />)).toBe(
      "Pantry manager",
    );
    expect(
      renderToStaticMarkup(
        <TargetChip
          label="Pantry manager"
          onChange={ignore}
          options={[options[0] ?? { id: "a", label: "x" }]}
        />,
      ),
    ).toBe("Pantry manager");
  });

  it("becomes a menu button when the caller can switch", () => {
    const html = renderToStaticMarkup(
      <TargetChip
        label="Pantry manager"
        onChange={ignore}
        options={options}
        selected="a"
      />,
    );
    expect(html).toContain("Change the Project");
    expect(html).toContain("Pantry manager");
  });
});

describe("Composer mentions", () => {
  const source = mentionSourceOf(PREVIEW_DATA, "pantry", SAMPLE_DIRECTORY);

  const withMentions = (draft: string) =>
    renderToStaticMarkup(
      <Composer
        draft={draft}
        mentions={source}
        onDraftChange={ignore}
        onSend={ignore}
        reach={NO_REACH}
        turn={{ kind: "idle" }}
      />,
    );

  it("opens the mention menu on an @ and names the list from the field", () => {
    const html = withMentions("Ask @sa");
    expect(html).toContain('role="listbox"');
    expect(html).toContain("Sam Okafor");
    expect(html).toContain('aria-expanded="true"');
    expect(html).toMatch(/aria-activedescendant="[^"]*-person-sam"/u);
  });

  it("offers Projects after a ~ and Sessions after a #", () => {
    expect(withMentions("~pan")).toContain("Pantry");
    expect(withMentions("#sync")).toContain("Fix the sync retry");
  });

  it("keeps the menu closed for plain text and offers no private Project", () => {
    expect(withMentions("hello")).not.toContain('role="listbox"');
    expect(withMentions("~pay")).not.toContain("Payroll");
  });

  it("shows the mentions a draft names as chips above the field", () => {
    const html = withMentions("Ask @Sam Okafor ");
    expect(html).toContain('aria-label="Mentioned in this message"');
  });

  it("types @ as plain text without a mention source", () => {
    const html = renderToStaticMarkup(
      <Composer
        draft="Ask @sa"
        onDraftChange={ignore}
        onSend={ignore}
        reach={NO_REACH}
        turn={{ kind: "idle" }}
      />,
    );
    expect(html).not.toContain('role="listbox"');
    expect(html).not.toContain("Mentioned in this message");
  });

  it("lets the command menu win on a line that starts with a slash", () => {
    const html = renderToStaticMarkup(
      <Composer
        draft="/"
        mentions={source}
        onDraftChange={ignore}
        onSend={ignore}
        reach={BOTH}
        turn={{ kind: "idle" }}
      />,
    );
    expect(html).toMatch(/aria-activedescendant="[^"]*-new"/u);
  });
});
