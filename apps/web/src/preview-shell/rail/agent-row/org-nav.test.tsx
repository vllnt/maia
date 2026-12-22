import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ActiveExtensionsProvider } from "../../../extensions";
import { PREVIEW_DATA } from "../../testing/workspace";

import { countOf, OrgNav } from "./org-nav";

const AGENTS = (PREVIEW_DATA.agents ?? []).map((agent) => ({
  ...agent,
  // Nobody waits on the person, so the row shows its total.
  state: "idle" as const,
}));
const ROUTINES = PREVIEW_DATA.routines ?? [];

const navWith = (more?: {
  readonly agents?: boolean;
  readonly routines?: boolean;
}) =>
  renderToStaticMarkup(
    <OrgNav
      agents={AGENTS}
      {...(more === undefined ? {} : { more })}
      nav={{}}
      routines={ROUTINES}
      sections={["agents", "routines"]}
    />,
  );

describe("the rail's Agents and Routines counts", () => {
  it("count what the Node listed", () => {
    const html = navWith();
    expect(html).toContain(`>${String(AGENTS.length)}</span>`);
    expect(html).toContain(`>${String(ROUTINES.length)}</span>`);
    expect(html).not.toContain("+</span>");
  });

  it("say the Node holds more past the pages read, never a capped number", () => {
    const html = navWith({ agents: true, routines: true });
    expect(html).toContain(`>${String(AGENTS.length)}+</span>`);
    expect(html).toContain(`>${String(ROUTINES.length)}+</span>`);
    expect(countOf(1000, true)).toBe("1000+");
  });
});

describe("the rail's Tasks row", () => {
  const tasks = <OrgNav nav={{}} sections={["goals"]} />;

  it("shows while the Board extension is active", () => {
    expect(renderToStaticMarkup(tasks)).toContain(">Tasks</span>");
  });

  it("goes once the Board extension is off", () => {
    expect(
      renderToStaticMarkup(
        <ActiveExtensionsProvider active={[]}>
          {tasks}
        </ActiveExtensionsProvider>,
      ),
    ).not.toContain("Tasks");
  });
});
