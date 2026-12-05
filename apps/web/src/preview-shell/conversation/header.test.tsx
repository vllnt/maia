import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Header, type HeaderProps } from "./header";

const MARK = { initial: "P", kind: "initial" } as const;

const html = (extra: Partial<HeaderProps> = {}) =>
  renderToStaticMarkup(
    <Header
      mark={MARK}
      name="Fix the sync retry on slow networks"
      {...extra}
    />,
  );

describe("Header priority", () => {
  it("measures its own width, so a docked pane still collapses the meta line", () => {
    expect(html()).toContain("[container-type:inline-size]");
  });

  it("lets the title shrink with an ellipsis and keeps the scope tag at full size", () => {
    const markup = html({ scope: "Project" });
    expect(markup).toMatch(/<h1[^>]*min-w-0 truncate/u);
    expect(markup).toMatch(/shrink-0[^>]*>Project</u);
  });
});

describe("Header meta line", () => {
  const META = "Auto · Claude Code · Model L · Medium";

  it("shows the words in a header at least 900 px wide", () => {
    const markup = html({ meta: META });
    expect(markup).toMatch(
      /<span class="hidden[^"]*\[@container\(min-width:900px\)\]:inline">Auto · Claude Code/u,
    );
  });

  it("gives the words way first when space runs out", () => {
    expect(html({ meta: META })).toContain("shrink-[100]");
  });

  it("stands in marks for the words from 480 to 899 px, with the words as their label", () => {
    const markup = html({
      meta: META,
      metaMarks: <svg data-testid="mark" />,
    });
    expect(markup).toContain(`aria-label="${META}"`);
    expect(markup).toContain(
      "[@container(min-width:480px)_and_(max-width:899px)]:inline-flex",
    );
    expect(markup).toContain('data-testid="mark"');
  });

  it("draws no marks without any, and no line without a meta text", () => {
    expect(html({ meta: META })).not.toContain("max-width:899px");
    expect(html({ metaMarks: <svg /> })).not.toContain("max-width:899px");
    expect(html({ meta: "", metaMarks: <svg /> })).not.toContain(
      "max-width:899px",
    );
  });
});

describe("Header buttons", () => {
  it("shows Archive only where the page can archive, and no Settings button without a target", () => {
    expect(html()).not.toContain('aria-label="Archive"');
    expect(html()).not.toContain('aria-label="Settings"');
    expect(
      html({
        onArchive: () => {
          // The page archives through session.archive.
        },
      }),
    ).toContain('aria-label="Archive"');
  });

  it("offers Rename on the name where the page can rename, and a plain name elsewhere", () => {
    expect(html()).not.toContain('aria-label="Rename');
    const renamable = html({
      onRename: () => {
        // The page renames through session.rename.
      },
    });
    expect(renamable).toContain('aria-label="Rename');
    expect(renamable).toContain('aria-keyshortcuts="F2"');
  });
});

describe("Header Compact context", () => {
  it("shows the icon button with its name only when the Session offers it", () => {
    const markup = html({
      onCompact: () => {
        // The markup alone is under test.
      },
    });
    expect(markup).toMatch(
      /<button aria-label="Compact context"[^>]*title="Compact context"/u,
    );
    expect(markup).toContain("h-[var(--shell-header-btn)]");
    expect(html()).not.toContain("Compact context");
    expect(markup).not.toContain('disabled=""');
    const busy = html({
      compactBusy: true,
      onCompact: () => {
        // The markup alone is under test.
      },
    });
    expect(busy).toMatch(/aria-label="Compact context"[^>]*disabled=""/u);
  });
});
