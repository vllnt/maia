import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AutomationPane, HomePane } from "./home";
import { ROUTINES_FOLD } from "./routines";

import type { RoutineView } from "..";

const routineOf = (index: number): RoutineView => ({
  id: `routine-${String(index)}`,
  name: `Routine ${String(index)}`,
  schedule: { kind: "interval", summary: "Every 30m" },
  state: "active",
});

const LIST = Array.from({ length: ROUTINES_FOLD + 2 }, (_, index) =>
  routineOf(index + 1),
);

const NEW_HREF = "/preview/w/home/p/pantry?new=1";

describe("the dock's Home", () => {
  it("holds the Sessions and the goals line, and leaves the Agents and Routines to Automation", () => {
    const html = renderToStaticMarkup(
      <HomePane goals={<p>Goals line</p>} sessions={<p>Sessions list</p>} />,
    );
    expect(html).toContain("Sessions list");
    expect(html).toContain("Goals line");
    expect(html).not.toContain("Agents");
    expect(html).not.toContain("Routines");
  });
});

describe("the dock's Automation", () => {
  it("leaves the Agents section out on a page of no Project", () => {
    const html = renderToStaticMarkup(<AutomationPane />);
    expect(html).not.toContain("No Agents in this Project yet.");
  });

  it("says a Project has no Agents when its list is empty", () => {
    const html = renderToStaticMarkup(<AutomationPane agents={[]} />);
    expect(html).toContain("No Agents in this Project yet.");
  });

  it("says why an Agent waits on the person, in its tone, and turns its Chat link into Answer", () => {
    const html = renderToStaticMarkup(
      <HomePane
        agentHref={(id) => `/preview/w/home/a/${id}`}
        agents={[
          {
            id: "asks",
            name: "Asks",
            scope: { kind: "project" },
            state: "needs-you",
            waiting: { line: "Asked you a question", tone: "needs-you" },
          },
          {
            id: "broke",
            name: "Broke",
            scope: { kind: "project" },
            state: "needs-you",
            waiting: { line: "Failed", tone: "failed" },
          },
          { id: "calm", name: "Calm", scope: { kind: "project" } },
        ]}
        sessions={null}
      />,
    );
    expect(html).toMatch(
      /class="[^"]*--status-needs-you[^"]*" title="Asked you a question">Asked you a question</u,
    );
    expect(html).toMatch(
      /class="[^"]*--status-failed-text[^"]*" title="Failed">Failed</u,
    );
    expect(html).toContain('aria-label="Answer Asks" class=');
    expect(html).toContain('href="/preview/w/home/a/asks"');
    expect(html).toContain('aria-label="Answer Broke"');
    expect(html).toContain('aria-label="Chat with Calm"');
    expect(html).toContain("This Project");
  });
});

describe("the Routines on a Project's Automation", () => {
  const homeOf = (routines: Parameters<typeof AutomationPane>[0]["routines"]) =>
    renderToStaticMarkup(<AutomationPane routines={routines} />);

  it("counts every Routine, links each to its page and folds the list past the first rows", () => {
    const html = homeOf({
      hrefOf: (id) => `/preview/w/home/p/pantry/routines/${id}`,
      list: LIST,
      newHref: NEW_HREF,
    });
    expect(html).toContain('id="routines"');
    expect(html).toMatch(/Routines<span[^>]*>7<\/span>/u);
    expect(html).toContain(
      'href="/preview/w/home/p/pantry/routines/routine-1"',
    );
    expect(html).toContain(`Routine ${String(ROUTINES_FOLD)}<`);
    expect(html).not.toContain(`Routine ${String(ROUTINES_FOLD + 1)}<`);
    expect(html).toContain(`Show all ${String(LIST.length)}`);
    expect(html).toContain(`href="${NEW_HREF}"`);
  });

  it("reads N+ when the Node holds more than the pages read", () => {
    expect(homeOf({ list: LIST.slice(0, 2), more: true })).toMatch(
      /Routines<span[^>]*>2\+<\/span>/u,
    );
  });

  it("offers New Routine in the empty state of a Project's page", () => {
    const html = homeOf({ list: [], newHref: NEW_HREF });
    expect(html).toContain("No Routines yet.");
    expect(html.match(/>New Routine<\/a>/gu)).toHaveLength(2);
    expect(html).not.toContain("Show all");
  });

  it("shows no New Routine where no form can open", () => {
    expect(homeOf({ list: [] })).not.toContain("New Routine");
  });
});
