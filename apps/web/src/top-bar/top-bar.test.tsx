import { SidebarProvider, TooltipProvider } from "@vllnt/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { TopBar } from "./top-bar";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const CRUMBS = [
  { href: "/sessions?project=web", label: "#web" },
  { label: "Fix the flaky test" },
];

const bar = (pane?: { open: boolean }) =>
  renderToStaticMarkup(
    <SidebarProvider>
      <TooltipProvider>
        <TopBar
          crumbs={CRUMBS}
          {...(pane === undefined
            ? {}
            : { pane: { onMenu: ignore, onToggle: ignore, ...pane } })}
        />
      </TooltipProvider>
    </SidebarProvider>,
  );

describe("the top bar", () => {
  it("is 40 px high with a hairline under it, and has the breadcrumb #project › title", () => {
    const markup = bar();
    expect(markup).toContain("h-10");
    expect(markup).toContain("border-b border-border");
    expect(markup).toContain('aria-label="Breadcrumb"');
    expect(markup).toContain(">#web</span></a>");
    expect(markup).toContain('aria-current="page"');
    expect(markup).toContain("Fix the flaky test");
  });

  it("has Search and Project settings as quiet icons that do nothing yet", () => {
    const markup = bar();
    expect(markup).toMatch(/aria-disabled="true"[^>]*aria-label="Search"/u);
    expect(markup).toMatch(
      /aria-disabled="true"[^>]*aria-label="Project settings"/u,
    );
  });

  it("has a menu button for the sidebar below lg", () => {
    expect(bar()).toMatch(/<button[^>]*lg:hidden[^>]*aria-label="Menu"/u);
  });

  it("states whether the right pane is open on its toggle, which controls the pane", () => {
    expect(bar({ open: false })).toContain(
      'aria-controls="right-pane" aria-expanded="false" aria-label="Right pane"',
    );
    expect(bar({ open: true })).toContain(
      'aria-controls="right-pane" aria-expanded="true" aria-label="Right pane"',
    );
  });

  it("has no right-pane toggle on a page without a right pane", () => {
    expect(bar()).not.toContain("Right pane");
  });
});
