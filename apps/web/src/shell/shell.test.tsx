import { SidebarProvider, TooltipProvider } from "@vllnt/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SECTIONS, type SidebarProject } from "../navigation";
import type { NodeStatusView } from "../node-status";

import { Composer } from "./composer";
import {
  INSPECTOR_EMPTY,
  INSPECTOR_SECTIONS,
  LATER_VERSION_HINT,
  NEW_SESSION_HINT,
  pageTitle,
  REPLY_PLACEHOLDER,
  SESSION_ACTIONS,
  THEME_DICTIONARY,
} from "./copy";
import { Inspector } from "./inspector";
import { LaterSlice } from "./later-slice";
import { AppSidebar } from "./sidebar";
import { ShellTopBar } from "./top-bar";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const CONNECTED: NodeStatusView = {
  label: "Connected",
  text: "dogfood",
  tone: "success",
};

const NONE: NodeStatusView = {
  label: "Node unreachable",
  text: "None connected.",
  tone: "danger",
};

const project = (
  slug: string,
  sessionCount: number,
  current = false,
): SidebarProject => ({
  current,
  href: `/sessions?project=${slug}`,
  id: slug,
  sessions: Array.from({ length: sessionCount }, (_unused, index) => ({
    href: `/sessions?project=${slug}`,
    id: `${slug}_${String(index)}`,
    state: "Running",
    title: `Session ${String(index)}`,
    tone: "success" as const,
  })),
  slug,
});

const sidebar = (
  projects: readonly SidebarProject[],
  node: NodeStatusView = CONNECTED,
) =>
  renderToStaticMarkup(
    <SidebarProvider>
      <TooltipProvider>
        <AppSidebar
          node={node}
          onSignOut={ignore}
          projects={projects}
          title="Web fixture"
        />
      </TooltipProvider>
    </SidebarProvider>,
  );

describe("the page title", () => {
  it.each(SECTIONS)("names $href $title", ({ href, title }) => {
    expect(pageTitle(href)).toBe(title);
  });

  it("names the app for a path that is no place of it", () => {
    expect(pageTitle("/")).toBe("Maia");
    expect(pageTitle("/elsewhere")).toBe("Maia");
  });
});

describe("the shell copy", () => {
  it("gives the theme toggle every word it shows", () => {
    expect(Object.values(THEME_DICTIONARY.theme).every(Boolean)).toBe(true);
  });

  it("tells a person why New Session and the later rows do nothing", () => {
    expect(NEW_SESSION_HINT).toContain("later version");
    expect(LATER_VERSION_HINT).toContain("later version");
  });
});

describe("the sidebar", () => {
  it("has the projects, operations and nodes groups, an agents row and an account row", () => {
    const markup = sidebar([project("web-fixture", 1, true)]);
    ["projects", "operations", "nodes"].forEach((group) => {
      expect(markup).toContain(`>${group}</button>`);
    });
    expect(markup).toContain("Your agents");
    expect(markup).toContain("Account");
    expect(markup).toContain('aria-label="Sign out"');
  });

  it("is a 240 px column with a hairline on its right and the sidebar fill", () => {
    const markup = sidebar([]);
    expect(markup).toContain("w-60");
    expect(markup).toContain("border-r border-border bg-sidebar");
  });

  it("lists a Project as # slug, marks the active one, and nests its Sessions one line each", () => {
    const markup = sidebar([
      project("web-fixture", 2, true),
      project("other", 0),
    ]);
    expect(markup).toContain('aria-current="true"');
    expect(markup).toContain(">web-fixture</span>");
    expect(markup).toContain(">Session 0</span>");
    expect(markup).toContain(">Session 1</span>");
    expect(markup).toContain('data-kind="session"');
    expect(markup).toContain("No Sessions");
  });

  it("says the state of a Session in words, beside its dot", () => {
    expect(sidebar([project("web-fixture", 1)])).toContain(
      '<span class="sr-only">Running</span>',
    );
  });

  it("counts the Sessions behind N more after the first five", () => {
    const markup = sidebar([project("web-fixture", 8)]);
    expect(markup).toContain("3 more…");
    expect(markup).not.toContain(">Session 5</span>");
  });

  it("has no N more for a Project of a few Sessions", () => {
    expect(sidebar([project("web-fixture", 5)])).not.toContain("more…");
  });

  it("renders each operation, and the agents row, as an aria-disabled button with no link", () => {
    const markup = sidebar([]);
    expect(markup.match(/aria-disabled="true"/gu)).toHaveLength(
      // Three operations, the agents row and the New Session button.
      5,
    );
    ["routines", "inbox", "skills"].forEach((operation) => {
      expect(markup).not.toMatch(new RegExp(`href="/${operation}`, "u"));
    });
    expect(markup).toContain(LATER_VERSION_HINT);
  });

  it("names the Node with a health dot, or says none is connected", () => {
    expect(sidebar([])).toContain('aria-label="Node status: Connected"');
    expect(sidebar([])).toContain(">dogfood</span>");
    const markup = sidebar([], NONE);
    expect(markup).toContain('aria-label="Node status: Node unreachable"');
    expect(markup).toContain("None connected.");
  });
});

describe("the top bar", () => {
  const bar = (props: { branch?: string; inspectorOpen?: boolean }) =>
    renderToStaticMarkup(
      <SidebarProvider>
        <ShellTopBar
          crumbs={[
            { href: "/sessions?project=web", label: "#web" },
            { label: "Sessions" },
          ]}
          inspectorOpen={props.inspectorOpen ?? false}
          onToggleInspector={ignore}
          {...(props.branch === undefined ? {} : { branch: props.branch })}
        />
      </SidebarProvider>,
    );

  it("is 40 px high with a hairline under it, and has the breadcrumb #project / title", () => {
    const markup = bar({});
    expect(markup).toContain("h-10");
    expect(markup).toContain("border-b border-border");
    expect(markup).toContain('aria-label="Breadcrumb"');
    expect(markup).toContain(">#web</span></a>");
    expect(markup).toContain('aria-current="page"');
  });

  it("states whether the inspector is open on its toggle, which controls the panel", () => {
    expect(bar({})).toContain('aria-expanded="false" aria-label="Inspector"');
    expect(bar({ inspectorOpen: true })).toContain(
      'aria-expanded="true" aria-label="Inspector"',
    );
    expect(bar({})).toContain('aria-controls="inspector"');
  });

  it("shows the branch badge as a code pill only when the branch is known", () => {
    expect(bar({})).not.toContain("code-pill");
    expect(bar({ branch: "maia/fix" })).toContain(
      'class="code-pill shrink-0 text-muted-foreground">maia/fix</code>',
    );
  });

  it("offers Stop, Rename and Archive in a menu that waits for the Sessions slice", () => {
    expect(SESSION_ACTIONS).toStrictEqual(["Stop", "Rename", "Archive"]);
    expect(bar({})).toContain('aria-label="Session actions"');
  });
});

describe("the inspector", () => {
  it("is a labelled panel, hidden while shut and shown when open", () => {
    const shut = renderToStaticMarkup(<Inspector open={false} />);
    expect(shut).toContain('aria-label="Inspector"');
    expect(shut).toContain('id="inspector"');
    expect(shut).toMatch(/class="[^"]*\bhidden\b/u);
    const open = renderToStaticMarkup(<Inspector open />);
    expect(open).not.toMatch(/class="[^"]*\bhidden\b/u);
  });

  it("has a section for the worktree, held tasks, goal state and lifecycle, each asking for a Session", () => {
    const markup = renderToStaticMarkup(<Inspector open />);
    expect(INSPECTOR_SECTIONS).toStrictEqual([
      "worktree / branch / base ref",
      "held tasks",
      "goal state",
      "lifecycle",
    ]);
    INSPECTOR_SECTIONS.forEach((section) => {
      expect(markup).toContain(`>${section}</h3>`);
    });
    expect(markup.split(`>${INSPECTOR_EMPTY}</p>`)).toHaveLength(
      INSPECTOR_SECTIONS.length + 1,
    );
  });
});

describe("the composer", () => {
  it("is the chat input, off, with a dashed hairline and a Reply… placeholder", () => {
    const markup = renderToStaticMarkup(<Composer />);
    expect(markup).toContain("border-dashed border-composer");
    expect(markup).toContain(`placeholder="${REPLY_PLACEHOLDER}"`);
    expect(markup).toMatch(/<textarea[^>]*disabled/u);
    expect(markup).toMatch(/<button[^>]*disabled/u);
  });
});

describe("the page of a place a later version builds", () => {
  it("says Arrives in a later version and names the place", () => {
    const page = renderToStaticMarkup(<LaterSlice place="Agents" />);
    expect(page).toContain("Arrives in a later version");
    expect(page).toContain("Agents is not in this version of the app yet.");
  });
});
