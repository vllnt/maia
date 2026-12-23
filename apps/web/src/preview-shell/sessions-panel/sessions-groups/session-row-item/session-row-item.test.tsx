import { EXECUTOR_IDS } from "@maiaos/protocol/executor";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { SessionRow } from "../../..";

import { SessionRowItem } from "./session-row-item";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const markup = (
  session: Partial<SessionRow>,
  compact: boolean,
  href?: string,
) =>
  renderToStaticMarkup(
    <SessionRowItem
      compact={compact}
      {...(href === undefined ? {} : { href })}
      onAnswer={ignore}
      onFocus={ignore}
      onSelect={ignore}
      selected={false}
      session={{
        age: "1h",
        executor: "alpha",
        id: "a",
        result: "",
        status: "idle",
        statusLine: "Ready for your next message",
        title: "Fix the sync",
        when: "1h ago",
        ...session,
      }}
      tabStop
    />,
  );

describe("a Session row's goal and sub-agents", () => {
  it("marks them before the title, where the row's hover actions never cover them", () => {
    const html = markup(
      { goal: { state: "active", text: "Ship it." }, runningChildren: 2 },
      false,
    );
    expect(html.indexOf('aria-label="Goal: Ship it."')).toBeLessThan(
      html.indexOf("Fix the sync"),
    );
    expect(html).toContain('aria-label="2 sub-agents working"');
    expect(markup({}, false)).not.toContain("Goal:");
  });
});

describe("an unread Session row", () => {
  it("sets an unread Session's title bold and says Unread to a screen reader", () => {
    const html = markup({ unread: true }, false);
    expect(html).toContain("font-[var(--shell-fw-semibold)]");
    expect(html).toContain('<span class="sr-only">Unread: </span>Fix the sync');
    expect(markup({}, false)).not.toContain("Unread");
  });
});

describe("SessionRowItem", () => {
  it("keeps the row's hover fill while the pointer is on its actions beside it", () => {
    expect(markup({}, false)).toContain(
      "group-hover/row:bg-[oklch(var(--shell-row-hover))]",
    );
  });

  it("says the status in words under the title", () => {
    const html = markup({}, false);
    expect(html).toContain("Fix the sync");
    expect(html).toContain("Ready for your next message");
    expect(html).toContain("1h ago");
  });

  it("leads a failed Session's cause with a red Error pill", () => {
    const html = markup(
      { status: "failed", statusLine: "Stopped on an error" },
      false,
    );
    expect(html).toContain(">Failed<");
    expect(html).toContain("Stopped on an error");
    expect(markup({}, false)).not.toContain(">Failed<");
  });

  it("keeps a failed line whole in its tooltip, with the Node's own words under it", () => {
    const html = markup(
      {
        detail: "The local Maia node is saturated.",
        status: "failed",
        statusLine: "Failed: the Node was busy",
      },
      false,
    );
    expect(html).toContain(
      'title="Failed: the Node was busy\nThe local Maia node is saturated."',
    );
  });

  it("shows the question of a needs-you Session with an Answer action beside the row button", () => {
    const html = markup(
      { question: "Pin the version?", status: "needs-you" },
      false,
    );
    expect(html).toContain("Pin the version?");
    expect(html).toContain(">Answer<");
    expect(html).toContain('aria-expanded="false"');
    // The row button, the "…" button and the Answer action sit side by side: three buttons, none nested.
    expect(html.match(/<button/gu)).toHaveLength(3);
    expect(html).not.toMatch(/<button[^>]*>(?:(?!<\/button>).)*<button/u);
  });

  it("offers the Answer action to a Session the Node holds a prompt for, before the page read its text", () => {
    const html = markup(
      {
        status: "needs-you",
        statusLine: "Asked you a question",
        waitsFor: { kind: "question", requestId: "approval_one" },
      },
      false,
    );
    expect(html).toContain(">Answer<");
    expect(html).toContain('aria-keyshortcuts="Space"');
    expect(html).toContain("Asked you a question");
    expect(markup({ waitsFor: { kind: "question" } }, true)).not.toContain(
      ">Answer<",
    );
  });

  it("offers no Answer action to a Session that asks nothing", () => {
    const html = markup({}, false);
    expect(html).not.toContain(">Answer<");
    // The row button and its "…" menu button.
    expect(html.match(/<button/gu)).toHaveLength(2);
    expect(html).toContain('aria-label="More for Fix the sync"');
  });
});

describe("SessionRowItem marks and link", () => {
  it("draws the executor's logo, and the neutral glyph for an id with none", () => {
    expect(markup({ executorId: EXECUTOR_IDS.claudeCode }, false)).toContain(
      'viewBox="0 0 24 24"',
    );
    expect(markup({}, false)).toContain("lucide-square-terminal");
  });

  it("names the machine on the status line", () => {
    const machine = {
      executors: [],
      id: "m",
      load: 0,
      name: "studio-mac",
      online: true,
    };
    expect(markup({ machine }, false)).toContain(
      "Ready for your next message · studio-mac",
    );
    expect(markup({ machine }, true)).not.toContain("studio-mac");
  });

  it("is a real link when it has an address, and a button otherwise", () => {
    const html = markup({}, false, "/preview/w/x/p/y/s/a");
    expect(html).toMatch(/<a [^>]*data-session-row=""[^>]*>/u);
    expect(html).toContain('href="/preview/w/x/p/y/s/a"');
    expect(html.match(/<button/gu)).toHaveLength(1);
    expect(markup({}, false)).not.toContain("<a ");
  });

  it("keeps the title and the age in a compact row and drops the rest", () => {
    const html = markup(
      {
        question: "Pin the version?",
        status: "needs-you",
        statusLine: "Asked you a question",
      },
      true,
    );
    expect(html).toContain("Fix the sync");
    expect(html).toContain("1h ago");
    expect(html).not.toContain("Pin the version?");
    expect(html).not.toContain("Asked you a question");
    expect(html).not.toContain(">Answer<");
    expect(markup({ status: "failed" }, true)).not.toContain(">Failed<");
  });
});
