import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { entryOf } from "../testing/session-fixtures";

import { RightPane } from "./right-pane";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const THREAD = entryOf({
  id: "session_idle",
  state: "idle",
  status: "idle",
  title: "Plan the release",
});

const pane = (props: { open: boolean; projectId?: string }) =>
  renderToStaticMarkup(
    <RightPane
      isMajor
      now={Date.parse("2026-11-23T10:00:00.000Z")}
      onChanged={ignore}
      onClose={ignore}
      onPick={ignore}
      threads={[THREAD]}
      {...props}
    />,
  );

describe("the right pane", () => {
  it("is a labelled aside that the top bar's toggle controls", () => {
    const markup = pane({ open: true, projectId: "project_one" });
    expect(markup).toContain('aria-label="Right pane"');
    expect(markup).toContain('id="right-pane"');
  });

  it("is hidden while shut, with no scrim, and shown with one on a narrow screen when open", () => {
    const shut = pane({ open: false, projectId: "project_one" });
    expect(shut).toMatch(/<aside[^>]*class="[^"]*\bhidden\b/u);
    expect(shut).not.toContain("data-scrim");
    const open = pane({ open: true, projectId: "project_one" });
    expect(open).not.toMatch(/<aside[^>]*class="[^"]*\bhidden\b/u);
    expect(open).toContain('data-scrim="right-pane"');
  });

  it("has the Threads and Details tabs, and opens on Threads for a major Session", () => {
    const markup = pane({ open: true, projectId: "project_one" });
    expect(markup).toContain(">Threads</button>");
    expect(markup).toContain(">Details</button>");
    expect(markup).toMatch(/aria-selected="true"[^>]*>Threads<\/button>/u);
    expect(markup).toContain("Plan the release");
  });

  it("says No Project in Threads while there is no Project", () => {
    expect(pane({ open: true })).toContain("No Project");
  });
});
