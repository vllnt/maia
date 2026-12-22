import { describe, expect, it } from "vitest";

import { pathOf, type Route } from "../../frame";
import { inboxBadgeOf, inboxPath } from "../../inbox";
import { launcherItemsOf } from "../../launcher";
import { principalOf } from "../../people";
import { inboxMockOf } from "../../testing/inbox";
import { rosterOf } from "../../testing/roster";
import { PREVIEW_DATA } from "../../testing/workspace";
import { goIds, NATIVE_MENU_IDS } from "../../topbar";

import {
  answersCommand,
  bellRowsOf,
  commandPathOf,
  newGoalPathOf,
  nodeStateOf,
  titleOf,
} from "./top-row";

const PROJECT: Route = {
  kind: "project",
  projectId: "pantry",
  view: "home",
  workspaceId: "studio",
};

describe("commandPathOf", () => {
  it("opens the list a New command starts from", () => {
    expect(commandPathOf("new-goal", undefined, "studio")).toBe(
      newGoalPathOf("studio"),
    );
    expect(commandPathOf("new-agent", undefined, "studio")).toBe(
      pathOf({ kind: "agents", workspaceId: "studio" }),
    );
    expect(commandPathOf("new-routine", undefined, "studio")).toBe(
      `${pathOf({ kind: "routines", workspaceId: "studio" })}?new=1`,
    );
  });

  it("opens the form on the Project's page for a New Routine started in a Project", () => {
    expect(commandPathOf("new-routine", PROJECT, "studio")).toBe(
      `${pathOf(PROJECT)}?new=1`,
    );
    const session: Route = { ...PROJECT, kind: "session", sessionId: "sync" };
    expect(commandPathOf("new-routine", session, "studio")).toBe(
      `${pathOf(session)}?new=1`,
    );
    // After the query a Settings tab holds.
    expect(
      commandPathOf("new-routine", { ...PROJECT, view: "settings" }, "studio"),
    ).toBe(`${pathOf({ ...PROJECT, view: "settings" })}&new=1`);
    expect(
      commandPathOf(
        "new-routine",
        { kind: "goals", workspaceId: "studio" },
        "studio",
      ),
    ).toBe(`${pathOf({ kind: "routines", workspaceId: "studio" })}?new=1`);
  });

  it("switches the Project's tab between Home and Settings", () => {
    expect(commandPathOf("tab-settings", PROJECT, "studio")).toBe(
      pathOf({ ...PROJECT, view: "settings" }),
    );
    expect(commandPathOf("tab-home", PROJECT, "studio")).toBe(
      pathOf({ ...PROJECT, view: "home" }),
    );
    expect(commandPathOf("tab-settings", PROJECT, "studio")).not.toBe(
      commandPathOf("tab-home", PROJECT, "studio"),
    );
  });

  it("leaves the tabs alone outside a Project", () => {
    expect(
      commandPathOf(
        "tab-settings",
        { kind: "goals", workspaceId: "studio" },
        "studio",
      ),
    ).toBeUndefined();
    expect(commandPathOf("tab-home", undefined, "studio")).toBeUndefined();
  });

  it("gives no page to a command that is not one", () => {
    expect(commandPathOf("go-back", PROJECT, "studio")).toBeUndefined();
    expect(commandPathOf("launcher", PROJECT, "studio")).toBeUndefined();
  });

  it("opens a scratch Session for New Session (no Project), as the launcher's row does", () => {
    expect(commandPathOf("new-loose-session", PROJECT, "studio")).toBe(
      pathOf({ kind: "new-loose", workspaceId: "studio" }),
    );
  });
});

describe("titleOf", () => {
  it("names the deepest thing the page shows", () => {
    expect(
      titleOf({ project: "Pantry", session: "Fix sync", workspace: "Studio" }),
    ).toBe("Fix sync");
    expect(titleOf({ agent: "Scout", workspace: "Studio" })).toBe("Scout");
    expect(titleOf({ project: "Pantry", workspace: "Studio" })).toBe("Pantry");
  });

  it("stays empty on a Workspace page, which the switcher already names", () => {
    expect(titleOf({ workspace: "Studio" })).toBe("");
    expect(titleOf({})).toBe("");
  });
});

describe("bellRowsOf", () => {
  it("carries the Inbox counter and sends every row to the Inbox page", () => {
    const items = inboxMockOf("maia-labs");
    const rows = bellRowsOf("maia-labs", items);
    expect(rows.filter(({ read }) => !read)).toHaveLength(inboxBadgeOf(items));
    expect(rows.every(({ href }) => href === inboxPath("maia-labs"))).toBe(
      true,
    );
  });

  it("names each actor from the Workspace's roster", () => {
    const roster = rosterOf("maia-labs");
    const titles = new Map(
      bellRowsOf("maia-labs", inboxMockOf("maia-labs"), { roster }).map(
        ({ id, title }) => [id, title] as const,
      ),
    );
    const expected = inboxMockOf("maia-labs")
      .filter(({ id }) => titles.has(id))
      .map(({ actorId, id, summary }) => [
        id,
        `${principalOf(roster, actorId)?.name ?? actorId} ${summary}`,
      ]);
    expect(expected.length).toBeGreaterThan(0);
    expect(expected).toEqual(
      expected.map(([id]) => [id, titles.get(id ?? "")]),
    );
  });

  it("orders machine pressure and Inbox rows by when they arrived", () => {
    const workspaceId = "maia-labs";
    const items = inboxMockOf(workspaceId).filter(
      (item) => item.state === "open",
    );
    const times = items.map((item) => Date.parse(item.at));
    const earlier = Math.min(...times) - 1;
    const later = Math.max(...times) + 1;
    const notifications = bellRowsOf(workspaceId, items, {
      fleet: {
        active: new Map(),
        diskIncidents: new Map(),
        hosts: [],
        now: later,
        transitions: [
          { at: later, id: "remote:node-b", name: "node-b" },
          {
            at: earlier,
            id: "remote:node-b",
            name: "node-b",
            pressure: { level: "overloaded", resources: ["disk"] },
          },
        ],
      },
    });
    expect(notifications[0]?.title).toBe("node-b recovered");
    expect(notifications.slice(1, -1)).toHaveLength(items.length);
    expect(notifications.at(-1)).toMatchObject({
      detail: "disk",
      title: "node-b is overloaded",
    });
  });
});

describe("answersCommand", () => {
  it("answers every command a shell's native menu bar lists", () => {
    const unanswered = [
      ...Object.values(NATIVE_MENU_IDS).flat(),
      ...goIds(),
    ].filter((id) => !answersCommand(id, PROJECT, "studio"));
    expect(unanswered).toEqual([]);
  });

  it("answers every command a launcher row runs, on any page", () => {
    const run = launcherItemsOf(PREVIEW_DATA, "maia-labs").flatMap(
      ({ target }) => (target.kind === "command" ? [target.command] : []),
    );
    expect(run.length).toBeGreaterThan(0);
    expect(
      run.filter((id) => !answersCommand(id, undefined, "maia-labs")),
    ).toEqual([]);
  });
});

describe("nodeStateOf", () => {
  it("reads reconnecting from the connection, whatever the last read found", () => {
    expect(
      nodeStateOf("ready", { state: "reconnecting", unreachable: true }),
    ).toBe("reconnecting");
  });

  it("reads offline while the connection calls the Node offline or the sign-in expired", () => {
    expect(nodeStateOf("ready", { state: "offline", unreachable: false })).toBe(
      "offline",
    );
    expect(
      nodeStateOf("ready", { state: "authExpired", unreachable: false }),
    ).toBe("offline");
  });

  it("reads the last read while the connection is connected", () => {
    expect(
      nodeStateOf("ready", { state: "connected", unreachable: false }),
    ).toBe("connected");
    expect(
      nodeStateOf("ready", { state: "connected", unreachable: true }),
    ).toBe("offline");
    expect(
      nodeStateOf("starting", { state: "connected", unreachable: false }),
    ).toBe("offline");
  });
});
