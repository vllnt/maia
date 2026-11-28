import { statusDotVariants } from "@vllnt/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { entryOf } from "../testing/session-fixtures";

import { ThreadsList } from "./list";

const NOW = Date.parse("2026-11-23T10:00:00.000Z");

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const ENTRIES = [
  entryOf({
    executor: { connectionId: "connection_one", kind: "claude-code" },
    id: "session_question",
    status: "question",
    title: "Which database?",
    updatedAt: "2026-11-23T09:41:00.000Z",
  }),
  entryOf({
    id: "session_approval",
    status: "approval",
    title: "Run the migration",
    updatedAt: "2026-11-23T09:30:00.000Z",
  }),
  entryOf({
    failure: { code: "internal_error", message: "Tests did not pass" },
    id: "session_error",
    state: "failed",
    status: "error",
    title: "Fix the flaky test",
    updatedAt: "2026-11-23T09:00:00.000Z",
  }),
  entryOf({
    id: "session_working",
    status: "working",
    title: "Write the docs",
    updatedAt: "2026-11-22T22:00:00.000Z",
  }),
  entryOf({
    id: "session_idle",
    state: "idle",
    status: "idle",
    title: "Plan the release",
    updatedAt: "2026-11-23T08:00:00.000Z",
  }),
  entryOf({
    id: "session_done",
    state: "stopped",
    status: "done",
    title: "Ship the fix",
    updatedAt: "2026-11-20T10:00:00.000Z",
  }),
];

const list = (focusedId?: string) =>
  renderToStaticMarkup(
    <ThreadsList
      entries={ENTRIES}
      focusedId={focusedId}
      now={NOW}
      onPick={ignore}
      projectId="project_one"
    />,
  );

const countOf = (markup: string, bucket: string) =>
  new RegExp(`data-count="${bucket}">(\\d+)</span>`, "u").exec(markup)?.[1];

describe("the Threads list", () => {
  const markup = list();

  it("has the four sections in order, each with its count", () => {
    const names = [...markup.matchAll(/<h2[^>]*><span>([^<]+)<\/span>/gu)].map(
      ([, name]) => name,
    );
    expect(names).toStrictEqual(["Needs you", "Working", "Idle", "Done"]);
    expect(countOf(markup, "needsYou")).toBe("3");
    expect(countOf(markup, "working")).toBe("1");
    expect(countOf(markup, "idle")).toBe("1");
    expect(countOf(markup, "done")).toBe("1");
  });

  it("says why a Needs you row needs a person", () => {
    expect(markup).toContain("Asked you a question");
    expect(markup).toContain("Approval needed");
    // A failure reads in plain words; the Node's own text is never the line.
    expect(markup).toContain(">Failed<");
    expect(markup).not.toContain("Tests did not pass");
  });

  it("marks a waiting row with an amber dot and its harness, a done row with a green dot", () => {
    expect(markup).toContain('data-marker="needsYou"');
    expect(markup).toContain('data-harness="claude-code"');
    expect(markup).toContain('data-marker="done"');
    expect(markup).toContain(statusDotVariants({ tone: "success" }));
    expect(markup).toContain(statusDotVariants({ tone: "warning" }));
  });

  it("marks a working row with a ring that turns and an idle row with a muted ring", () => {
    expect(markup).toContain('data-marker="working"');
    expect(markup).toContain("motion-safe:animate-spin");
    expect(markup).toContain('data-marker="idle"');
  });

  it("tells an idle row it is ready, and says nothing more on a working or done row", () => {
    expect(markup.match(/>Ready</gu)).toHaveLength(1);
  });

  it("ends each row with its age", () => {
    ["19m", "30m", "1h", "12h", "2h", "3d"].forEach((age) => {
      expect(markup).toContain(`tabular-nums">${age}</span>`);
    });
  });

  it("links each row to its Session in the centre pane", () => {
    expect(markup).toContain(
      'href="/sessions?project=project_one&amp;session=session_question"',
    );
    expect(markup).toContain('title="Which database?"');
  });

  it("marks the focused row as the current page", () => {
    expect(list("session_idle")).toMatch(
      /aria-current="page"[^>]*href="[^"]*session=session_idle"/u,
    );
    expect(markup).not.toContain("aria-current");
  });

  it("shows four empty sections with a zero count when there are no Threads", () => {
    const empty = renderToStaticMarkup(
      <ThreadsList
        entries={[]}
        now={NOW}
        onPick={ignore}
        projectId="project_one"
      />,
    );
    expect(countOf(empty, "needsYou")).toBe("0");
    expect(empty).not.toContain("<li");
  });
});
