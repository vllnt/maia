import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { EmptyState } from "./empty";
import { ErrorState } from "./failed";
import { LoadingState } from "./skeleton";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const count = (text: string, part: string): number =>
  text.split(part).length - 1;

describe("EmptyState", () => {
  it("shows the title, the sentence and the one action", () => {
    const markup = renderToStaticMarkup(
      <EmptyState
        action={<button type="button">Add one</button>}
        title="Nothing yet"
      >
        Items appear here.
      </EmptyState>,
    );
    expect(markup).toContain("Nothing yet");
    expect(markup).toContain("Items appear here.");
    expect(count(markup, "<button")).toBe(1);
  });

  it("draws no action when none is given", () => {
    const markup = renderToStaticMarkup(
      <EmptyState title="Nothing yet">Items appear here.</EmptyState>,
    );
    expect(markup).not.toContain("<button");
  });
});

describe("LoadingState", () => {
  it("announces the label to a screen reader and hides the blocks", () => {
    const markup = renderToStaticMarkup(<LoadingState label="Loading it" />);
    expect(markup).toContain('role="status"');
    expect(markup).toContain('aria-busy="true"');
    expect(markup).toContain('<span class="sr-only">Loading it</span>');
    expect(markup).toContain('aria-hidden="true"');
  });

  it("draws a row of the final height for each block and row asked for", () => {
    const markup = renderToStaticMarkup(
      <LoadingState blocks={2} label="Loading it" rows={4} />,
    );
    expect(count(markup, "h-14")).toBe(8);
  });

  it("shows one line of text motion and still outlines, with no pulse", () => {
    const markup = renderToStaticMarkup(<LoadingState label="Loading it" />);
    expect(count(markup, "ascii-load")).toBe(1);
    expect(markup).not.toContain("animate-pulse");
    expect(markup).not.toContain("--shell-bubble-bg");
  });

  it("waits before it shows, so a quick answer never flashes it", () => {
    const markup = renderToStaticMarkup(<LoadingState label="Loading it" />);
    expect(markup).toContain("delay-150");
    expect(markup).toContain("motion-reduce:animate-none");
  });
});

describe("ErrorState", () => {
  const home = { href: "/preview/settings", label: "All settings" };

  it("alerts with the title, the cause, a retry and a way out", () => {
    const markup = renderToStaticMarkup(
      <ErrorState home={home} retry={ignore} title="Could not load">
        The Node did not answer.
      </ErrorState>,
    );
    expect(markup).toContain('role="alert"');
    expect(markup).toContain("Could not load");
    expect(markup).toContain("The Node did not answer.");
    expect(markup).toContain("Retry");
    expect(markup).toContain('href="/preview/settings"');
    expect(markup).toContain("All settings");
  });

  it("keeps the request id behind a disclosure and says when there is none", () => {
    const withId = renderToStaticMarkup(
      <ErrorState
        home={home}
        requestId="req_123"
        retry={ignore}
        title="Could not load"
      >
        Try again.
      </ErrorState>,
    );
    const without = renderToStaticMarkup(
      <ErrorState home={home} retry={ignore} title="Could not load">
        Try again.
      </ErrorState>,
    );
    expect(withId).toContain("<details");
    expect(withId).toContain("req_123");
    expect(without).toContain("not reported");
  });
});
