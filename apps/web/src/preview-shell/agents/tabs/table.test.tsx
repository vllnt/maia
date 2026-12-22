import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { agentsMockOf } from "../../testing/agents";
import { PREVIEW_DATA } from "../../testing/workspace";
import { agentExecutorsOf } from "../model";
import { AgentListProvider } from "../model";

import { WorkspaceAgents } from "./table";

const PROJECTS = PREVIEW_DATA.projects.map(({ id, name }) => ({ id, name }));

const pageOf = (agents = agentsMockOf()) =>
  renderToStaticMarkup(
    <AgentListProvider base={agents}>
      <WorkspaceAgents
        executors={agentExecutorsOf(PREVIEW_DATA)}
        projects={PROJECTS}
        workspaceId="maia-labs"
      />
    </AgentListProvider>,
  );

describe("the Workspace's Agents list", () => {
  it("names each column over the rows, so Never reads as the last run", () => {
    const html = pageOf();
    expect(
      ["Agent", "Scope", "State", "Runs on", "Last run"].filter(
        (label) => !html.includes(`>${label}</span>`),
      ),
    ).toEqual([]);
    expect(html).toContain('<span class="sr-only">Last run: </span>');
  });

  it("shows the Project filter as a filter that names what it filters, not as a fourth tab", () => {
    const html = pageOf();
    expect(html).toContain("Project:</span>Any");
    expect(html).not.toContain(">Any Project<");
  });

  it("keeps each Agent's scope and state under its name on a phone, where those columns leave (UI-AUDIT W19)", () => {
    const phone = [
      ...pageOf().matchAll(
        /<span class="\[@container\(min-width:30rem\)\]:hidden">([^<]*)<\/span>/gu,
      ),
    ].map(([, line]) => line);
    expect(phone).toHaveLength(agentsMockOf().length);
    expect(phone.filter((line) => !/^\S.* · \S/u.test(line ?? ""))).toEqual([]);
  });

  it("shows no column names over an empty list", () => {
    const html = pageOf([]);
    expect(html).toContain("No Agents here yet.");
    expect(html).not.toContain(">Last run</span>");
  });
});
