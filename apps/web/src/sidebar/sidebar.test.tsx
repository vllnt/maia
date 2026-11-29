import { SidebarProvider, TooltipProvider } from "@vllnt/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AGENTS_ROW, OPERATIONS } from "../navigation";
import type { NodeStatusView } from "../node-status";
import { LATER_VERSION_HINT } from "../rows";
import { entryOf } from "../testing/session-fixtures";
import {
  NOW as USAGE_NOW,
  snapshotOf,
  usageResult,
  windowOf,
} from "../testing/usage-fixtures";
import { displayUsage } from "../usage";

import { AppSidebar } from "./app-sidebar";
import { THEME_DICTIONARY } from "./copy";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const NOW = Date.parse("2026-11-23T10:00:00.000Z");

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

const ONE = { id: "project_one", name: "Web fixture" };
const TWO = { id: "project_two", name: "Second" };

const ENTRIES = [
  entryOf({
    createdAt: "2026-11-23T07:00:00.000Z",
    id: "session_major",
    status: "working",
    title: "Main thread",
    updatedAt: "2026-11-23T09:59:00.000Z",
  }),
  entryOf({
    createdAt: "2026-11-22T07:00:00.000Z",
    id: "session_question",
    status: "question",
    title: "Which database?",
    updatedAt: "2026-11-23T09:41:00.000Z",
  }),
  entryOf({
    createdAt: "2026-11-21T07:00:00.000Z",
    id: "session_error",
    state: "failed",
    status: "error",
    title: "Fix the flaky test",
    updatedAt: "2026-11-23T09:00:00.000Z",
  }),
  entryOf({
    createdAt: "2026-11-20T07:00:00.000Z",
    id: "session_working",
    status: "working",
    title: "Write the docs",
    updatedAt: "2026-11-22T22:00:00.000Z",
  }),
];

type Props = Partial<Parameters<typeof AppSidebar>[0]>;

const render = (props: Props) =>
  renderToStaticMarkup(
    <SidebarProvider>
      <TooltipProvider>
        <AppSidebar
          activeId={ONE.id}
          node={CONNECTED}
          now={NOW}
          onNewSession={ignore}
          onSignOut={ignore}
          projects={[ONE, TWO]}
          sessions={new Map([[ONE.id, ENTRIES]])}
          {...props}
        />
      </TooltipProvider>
    </SidebarProvider>,
  );

const sidebar = (
  node: NodeStatusView = CONNECTED,
  focusedId?: string,
  updates?: { readonly current: boolean; readonly version?: string },
) => render({ focusedId, node, updates });

describe("the projects group", () => {
  const markup = sidebar();

  it("has a quiet upper-case header with a filter and a New Session button", () => {
    expect(markup).toMatch(
      /<h2[^>]*uppercase[^>]*id="projects-heading">Projects<\/h2>/u,
    );
    expect(markup).toContain(
      'aria-label="Filter projects" aria-pressed="false"',
    );
    expect(markup).toMatch(
      /<button[^>]*aria-haspopup="dialog"[^>]*aria-label="New Session"/u,
    );
    expect(markup).not.toMatch(
      /aria-disabled="true"[^>]*aria-label="New Session"/u,
    );
  });

  it("gives each Project a New Session button that names it", () => {
    expect(markup).toMatch(
      /aria-haspopup="dialog"[^>]*aria-label="New Session in web-fixture"/u,
    );
    expect(markup).toMatch(
      /aria-haspopup="dialog"[^>]*aria-label="New Session in second"/u,
    );
  });

  it("tells a person why a row waits for a later version", () => {
    expect(LATER_VERSION_HINT).toContain("later version");
  });

  it("lists each project as #slug, opening its major Session, and marks the active one", () => {
    expect(markup).toContain('href="/sessions?project=project_one"');
    expect(markup).toContain('href="/sessions?project=project_two"');
    expect(markup).toContain(">web-fixture</span>");
    expect(markup).toContain('aria-current="true"');
  });

  it("nests every Session but the major one, a truncated line each", () => {
    expect(markup).not.toContain("Main thread");
    ["Which database?", "Fix the flaky test", "Write the docs"].forEach(
      (title) => {
        expect(markup).toContain(`title="${title}"`);
        expect(markup).toContain(`>${title}</span>`);
      },
    );
    expect(markup).toContain("truncate");
  });

  it("marks input with an amber ? and blocked with a red !, each named for a screen reader", () => {
    expect(markup).toMatch(/text-warning[^>]*data-mark="input">\?<\/span>/u);
    expect(markup).toMatch(
      /text-destructive[^>]*data-mark="blocked">!<\/span>/u,
    );
    expect(markup).toContain('<span class="sr-only">Needs your input</span>');
    expect(markup).toContain('<span class="sr-only">Blocked</span>');
    expect(markup.match(/data-mark=/gu)).toHaveLength(2);
  });
});

describe("the rows of a project", () => {
  const markup = sidebar();

  it("ends each row with a muted age, and draws no unread dot", () => {
    ["19m", "1h", "12h"].forEach((age) => {
      expect(markup).toContain(`tabular-nums">${age}</span>`);
    });
    expect(markup).not.toContain("bg-info");
  });

  it("leaves room for a kind marker on each row and draws none", () => {
    expect(markup.match(/data-slot="kind"><\/span>/gu)).toHaveLength(3);
  });

  it("marks the focused sub-session as the current page", () => {
    expect(sidebar(CONNECTED, "session_question")).toMatch(
      /aria-current="page"[^>]*href="\/sessions\?project=project_one&amp;session=session_question"/u,
    );
  });

  it("says No Projects when the Node lists none", () => {
    const empty = renderToStaticMarkup(
      <SidebarProvider>
        <TooltipProvider>
          <AppSidebar
            node={CONNECTED}
            now={NOW}
            onNewSession={ignore}
            onSignOut={ignore}
            projects={[]}
            sessions={new Map()}
          />
        </TooltipProvider>
      </SidebarProvider>,
    );
    expect(empty).toContain("No Projects");
  });

  it("says it is reading, never No Projects, before the Node's first answer", () => {
    const reading = renderToStaticMarkup(
      <SidebarProvider>
        <TooltipProvider>
          <AppSidebar
            node={CONNECTED}
            now={NOW}
            onNewSession={ignore}
            onSignOut={ignore}
            sessions={new Map()}
          />
        </TooltipProvider>
      </SidebarProvider>,
    );
    expect(reading).not.toContain("No Projects");
    expect(reading).toContain("Reading the Projects…");
  });
});

describe("the rest of the sidebar", () => {
  it("is a 240 px column with a hairline on its right and the sidebar fill", () => {
    const markup = sidebar();
    expect(markup).toContain("w-60");
    expect(markup).toContain("border-r border-border bg-sidebar");
  });

  it("lists the operations, the agents row and Settings as aria-disabled buttons with no link", () => {
    const markup = sidebar();
    OPERATIONS.forEach((operation) => {
      expect(markup).toContain(operation);
      expect(markup).not.toMatch(new RegExp(`href="/${operation}`, "u"));
    });
    expect(markup).toContain(AGENTS_ROW);
    expect(markup).toContain("Settings");
    // Three operations, the agents row and Settings.
    expect(markup.match(/aria-disabled="true"/gu)).toHaveLength(5);
  });

  it("names the Node with a health dot, or says none is connected", () => {
    expect(sidebar()).toContain('aria-label="Node status: Connected"');
    expect(sidebar()).toContain(">dogfood</span>");
    const markup = sidebar(NONE);
    expect(markup).toContain('aria-label="Node status: Node unreachable"');
    expect(markup).toContain("None connected.");
  });

  it("links the Node row to Updates and shows the version the updater recorded, in muted mono", () => {
    const markup = sidebar(CONNECTED, undefined, {
      current: false,
      version: "0.4.0",
    });
    expect(markup).toMatch(/<a[^>]*href="\/updates"/u);
    expect(markup).toMatch(
      /<span[^>]*font-mono text-muted-foreground[^>]*data-testid="node-version">0\.4\.0<\/span>/u,
    );
    expect(markup).not.toContain('aria-current="page"');
  });

  it("shows no version when the updater recorded none, and marks Updates current on its page", () => {
    expect(sidebar()).not.toContain('data-testid="node-version"');
    expect(sidebar()).toMatch(/<a[^>]*href="\/updates"/u);
    expect(sidebar(CONNECTED, undefined, { current: true })).toMatch(
      /<a[^>]*aria-current="page"[^>]*href="\/updates"/u,
    );
  });

  it("links the Node row even when no Node is connected, so the page can say why", () => {
    expect(sidebar(NONE)).toMatch(/<a[^>]*href="\/updates"/u);
  });

  it("has an account row with the theme toggle and sign out", () => {
    const markup = sidebar();
    expect(markup).toContain("Account");
    expect(markup).toContain('aria-label="Sign out"');
    expect(Object.values(THEME_DICTIONARY.theme).every(Boolean)).toBe(true);
  });
});

describe("the usage meters", () => {
  const usage = displayUsage({
    readAt: USAGE_NOW,
    results: [
      usageResult(
        "connection-a",
        snapshotOf([windowOf({ usedPercent: 42, windowMinutes: 300 })]),
      ),
    ],
  });

  it("renders no usage block, heading or frame while the Node reports no usage", () => {
    [sidebar(), render({ usage: [] })].forEach((markup) => {
      expect(markup).not.toContain("Usage");
      expect(markup).not.toContain("usage-heading");
      expect(markup).not.toContain('data-testid="usage');
      expect(markup).not.toContain('role="meter"');
    });
  });

  it("shows the accounts under a Usage heading, between Settings and the account row", () => {
    const markup = render({ usage });
    expect(markup).toMatch(
      /<section[^>]*aria-labelledby="usage-heading"[^>]*><h2[^>]*uppercase[^>]*id="usage-heading">Usage<\/h2>/u,
    );
    expect(markup).toContain(">connection-a</p>");
    expect(markup).toContain('aria-valuenow="42"');
    const order = ["Settings", 'id="usage-heading"', "Account"].map((text) =>
      markup.indexOf(text),
    );
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order).toStrictEqual([...order].sort((a, b) => a - b));
  });
});
