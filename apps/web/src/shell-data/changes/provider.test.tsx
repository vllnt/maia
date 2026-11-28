import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { connectPage } from "../../connection";
import { agentChange } from "../../preview-shell/agents";
import {
  projectChange,
  useProjectRead,
} from "../../preview-shell/project-settings";
import { routineChange } from "../../preview-shell/routines";
import { fakePage, refused } from "../../testing/fake-page";

import { ChangesOn, LiveChanges } from "./provider";

/** What a rail row and a Routine row do: hold a change flow and show its step. */
const Rows = () => {
  const agent = agentChange.useChange();
  const routine = routineChange.useChange();
  const project = projectChange.useChange();
  const read = useProjectRead("project_one");
  return (
    <p>
      {agent.state.step} {routine.state.step} {project.state.step} {read.status}
    </p>
  );
};

/*
 * The live shell renders its tree beside HostProvider, as the app does: the
 * rail, the centre and the dock sit under LiveChanges with no provider of
 * the page's connection around them. They must render instead of throwing
 * "Render the Maia app inside <HostProvider>" into every page with a sidebar.
 */
describe("the live changes beside HostProvider", () => {
  it("renders the rows on the server and in the hydration pass, before the page connects", () => {
    expect(
      renderToStaticMarkup(
        <LiveChanges>
          <Rows />
        </LiveChanges>,
      ),
    ).toBe("<p>idle idle idle failed</p>");
  });

  it("gives the rows the page's connection once it connected, with no HostProvider around them", () => {
    const page = fakePage(refused);
    expect(
      renderToStaticMarkup(
        <ChangesOn page={connectPage(page.page, page.fetch)}>
          <Rows />
        </ChangesOn>,
      ),
    ).toBe("<p>idle idle idle loading</p>");
  });
});
