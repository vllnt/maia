import { Menubar } from "@vllnt/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Workspace } from "../..";

import { WorkspaceSheet } from "./sheet";
import {
  CREATE_WORKSPACE_REASON,
  splitWorkspaces,
  WorkspaceMenu,
  type WorkspaceViewProps,
} from "./workspaces";

describe("Create Workspace… while the page cannot create one", () => {
  it("says why and names the CLI line that does it", () => {
    expect(CREATE_WORKSPACE_REASON).toMatch(/^Not offered here yet\./u);
    expect(CREATE_WORKSPACE_REASON).toContain(
      "maia container create --input-stdin --dry-run",
    );
  });
});

const PERSONAL: Workspace = { id: "me", kind: "personal", name: "Personal" };
const LABS: Workspace = { id: "labs", name: "Maia Labs", needsYou: 6 };
const CLIENT: Workspace = { id: "client", kind: "team", name: "Client work" };

describe("splitWorkspaces", () => {
  it("takes Personal apart from the team Workspaces, which keep their order", () => {
    expect(splitWorkspaces([LABS, PERSONAL, CLIENT])).toEqual({
      personal: PERSONAL,
      teams: [LABS, CLIENT],
    });
  });

  it("reads a Workspace with no kind as a team", () => {
    expect(splitWorkspaces([LABS]).teams).toEqual([LABS]);
  });

  it("has no Personal when the list holds none", () => {
    expect(splitWorkspaces([LABS, CLIENT]).personal).toBeUndefined();
  });

  it("has no teams when only Personal exists, and none at all for an empty list", () => {
    expect(splitWorkspaces([PERSONAL]).teams).toEqual([]);
    expect(splitWorkspaces([])).toEqual({ personal: undefined, teams: [] });
  });

  it("leaves the input as it was", () => {
    const input = [LABS, PERSONAL];
    splitWorkspaces(input);
    expect(input).toEqual([LABS, PERSONAL]);
  });
});

describe("the switcher's trigger", () => {
  // The rows `shellDataOf` gives for the live Docs and Web fixtures, seen from Docs fixture: its Inbox shows 0, Web fixture's 1.
  const props: WorkspaceViewProps = {
    currentId: "container_docs",
    onSelect: () => {
      // These tests render the trigger and pick nothing.
    },
    user: { handle: "ada", name: "Ada" },
    workspaces: [
      { id: "container_docs", name: "Docs fixture" },
      { id: "container_web", name: "Web fixture", needsYou: 1 },
    ],
  };
  const triggers = (shown: WorkspaceViewProps) => [
    renderToStaticMarkup(
      <Menubar>
        <WorkspaceMenu {...shown} />
      </Menubar>,
    ),
    renderToStaticMarkup(<WorkspaceSheet {...shown} />),
  ];

  it("puts no number beside a Workspace with nothing waiting, as its Inbox and bell show none, and marks the other Workspace with a dot", () => {
    triggers(props).forEach((html) => {
      expect(html).not.toContain("need you");
      expect(html).toContain("data-elsewhere");
      expect(html).toContain(
        "Workspace: Docs fixture. 1 waiting in other Workspaces. Switch Workspace",
      );
    });
  });

  it("on a phone page with its own title, shows the Workspace's tile alone and keeps its name in the label", () => {
    const html = renderToStaticMarkup(<WorkspaceSheet {...props} compact />);
    expect(html).not.toContain(">Docs fixture<");
    expect(html).toContain('aria-label="Workspace: Docs fixture.');
    expect(renderToStaticMarkup(<WorkspaceSheet {...props} />)).toContain(
      ">Docs fixture<",
    );
  });

  it("shows the current Workspace's own count, the number of its Inbox", () => {
    triggers({ ...props, currentId: "container_web" }).forEach((html) => {
      expect(html).toContain('aria-label="1 need you"');
      expect(html).not.toContain("data-elsewhere");
      expect(html).toContain(
        "Workspace: Web fixture. 1 need you here. Switch Workspace",
      );
    });
  });
});
