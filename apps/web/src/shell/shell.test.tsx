import { SidebarProvider, TooltipProvider } from "@vllnt/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LaterSlice } from "./later-slice";

describe("the page of a place a later version builds", () => {
  const page = renderToStaticMarkup(
    <SidebarProvider>
      <TooltipProvider>
        <LaterSlice place="Agents" />
      </TooltipProvider>
    </SidebarProvider>,
  );

  it("says Arrives in a later version and names the place", () => {
    expect(page).toContain("Arrives in a later version");
    expect(page).toContain("Agents is not in this version of the app yet.");
  });

  it("has the top bar named for the place, and the app as its screen-reader h1", () => {
    expect(page).toContain('aria-label="Breadcrumb"');
    expect(page).toMatch(/<h1[^>]*sr-only[^>]*>Maia<\/h1>/u);
    expect(page).toMatch(/<h2[^>]*>Agents<\/h2>/u);
  });
});
