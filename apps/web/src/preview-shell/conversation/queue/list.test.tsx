import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { QueuedList } from "./list";
import type { QueueActions, QueuedRow } from "./row";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const ACTIONS: QueueActions = {
  onEdit: ignore,
  onPromote: ignore,
  onReadText: ignore,
  onRemove: ignore,
};

const ROW: QueuedRow = {
  id: "turn_one",
  revision: "1",
  text: "Then the month view",
};

const LABELS = [
  "Send now: Then the month view",
  "Edit queued message: Then the month view",
  "Remove queued message: Then the month view",
];

const markup = (rows: readonly QueuedRow[], actions?: QueueActions) =>
  renderToStaticMarkup(<QueuedList actions={actions} rows={rows} />);

describe("QueuedList", () => {
  it("shows nothing while no message waits", () => {
    expect(markup([], ACTIONS)).toBe("");
  });

  it("names Send now, Edit and Remove on each row after the message they act on", () => {
    const html = markup([ROW], ACTIONS);
    expect(html).toContain('aria-label="1 queued"');
    expect(
      LABELS.filter((label) => !html.includes(`aria-label="${label}"`)),
    ).toEqual([]);
  });

  it("reveals the actions on hover or keyboard focus, and keeps them shown on a touch screen", () => {
    const html = markup([ROW], ACTIONS);
    expect(html).toContain("group-hover:opacity-100");
    expect(html).toContain("group-focus-within:opacity-100");
    expect(html).toContain("[@media(hover:none)]:opacity-100");
  });

  it("holds the actions while a change is on its way, and says why the Node refused one", () => {
    const html = markup(
      [{ ...ROW, busy: true, problem: "That message already started." }],
      ACTIONS,
    );
    expect(html.match(/<button[^>]*disabled=""/gu)).toHaveLength(3);
    expect(html).toMatch(/role="alert"[^>]*>That message already started\./u);
  });

  it("lists the queue without actions where the Node offers none", () => {
    const html = markup([ROW]);
    expect(html).toContain("Then the month view");
    expect(html).not.toContain("<button");
  });
});
