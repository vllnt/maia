import { createElement } from "react";

import { sessionPermissionModes } from "@maiaos/protocol";
import { EXECUTOR_IDS } from "@maiaos/sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DEFAULT_WORKSPACE_ID } from "../../preview-shell";
import { Conversation } from "../../preview-shell/conversation";
import type { PickerOffer } from "../../preview-shell/conversation/picker";
import { entryOf } from "../../testing/session-fixtures";
import {
  snapshotOf,
  usageResult,
  windowOf,
} from "../../testing/usage-fixtures";
import { agentRecordOf, routineOf } from "../testing/records";

import { shellDataOf } from "./assemble";
import { home, live, manager } from "./testing/assemble-fixture";
import { heldThroughBusy, shownTranscripts } from "./transcript";

describe("shellDataOf", () => {
  it("holds the Node's parts alone: no Assistant, Agents, Routines, usage or picker the Node did not give", () => {
    const data = shellDataOf(live, DEFAULT_WORKSPACE_ID);
    expect(data.projects.map(({ name }) => name)).toEqual([
      "Web fixture",
      "Docs fixture",
    ]);
    expect(data.workspaces, "a refused index invents no Workspace").toEqual([
      { id: DEFAULT_WORKSPACE_ID, name: "Workspaces not readable" },
    ]);
    expect(
      shellDataOf({ ...live, containers: [] }, DEFAULT_WORKSPACE_ID).workspaces,
    ).toEqual([{ id: DEFAULT_WORKSPACE_ID, name: "Workspace" }]);
    expect(data.assistant).toBeUndefined();
    expect(data.agents).toBeUndefined();
    expect(data.routines).toBeUndefined();
    expect(data.projects[0]?.agents).toBeUndefined();
    expect(
      shellDataOf({ ...live, agents: [], routines: [] }, DEFAULT_WORKSPACE_ID),
    ).toMatchObject({ agents: [], routines: [] });
    expect(data.usage).toEqual([]);
    expect(data.pickerOptions).toBeUndefined();
    expect(data.panelTools).toBeUndefined();
    expect(data.inboxUnread).toBe(0);
  });

  it("marks the Agents, Routines and Sessions the Node holds more of than the pages read, so no count reads short", () => {
    expect(shellDataOf(live, DEFAULT_WORKSPACE_ID).more).toBeUndefined();
    // Routines run past per Project: this Workspace's Projects count, no other's.
    expect(
      shellDataOf(
        { ...live, more: { routines: new Set(["project_web", "elsewhere"]) } },
        DEFAULT_WORKSPACE_ID,
      ).more,
    ).toEqual({ routines: true, routinesIn: ["project_web"] });
    expect(
      shellDataOf(
        { ...live, more: { routines: new Set(["elsewhere"]) } },
        DEFAULT_WORKSPACE_ID,
      ).more,
    ).toBeUndefined();
    expect(
      shellDataOf(
        { ...live, more: { agents: true, sessions: new Set(["project_web"]) } },
        DEFAULT_WORKSPACE_ID,
      ).more,
    ).toEqual({ agents: true, sessions: true });
    expect(
      shellDataOf(
        { ...live, more: { sessions: new Set() } },
        DEFAULT_WORKSPACE_ID,
      ).more,
    ).toBeUndefined();
  });

  it("names each Session's tool groups and MCP servers in its picker, and none it did not choose", () => {
    const chosen = entryOf({
      id: "session_set",
      mcpServers: ["echo"],
      projectId: "project_web",
      status: "idle",
      tools: ["board"],
    });
    const data = shellDataOf(
      { ...live, byProject: new Map([["project_web", [chosen, home]]]) },
      DEFAULT_WORKSPACE_ID,
    );
    expect(data.pickers?.session_set).toMatchObject({
      mcpServers: ["echo"],
      tools: ["board"],
    });
    expect(data.pickers?.session_home).not.toHaveProperty("tools");
    expect(data.pickers?.session_home).not.toHaveProperty("mcpServers");
  });

  it("gives a Project's chat its manager's turn, picker and children", () => {
    const data = shellDataOf(live, DEFAULT_WORKSPACE_ID, [
      {
        messages: [{ index: 0, role: "user", text: "Plan", truncated: false }],
        running: false,
        sessionId: "session_manager",
      },
    ]);
    expect(data.turns?.project_web).toEqual({ kind: "working" });
    // A Codex Session takes a new model and effort from its next turn; one with no vendor executor takes neither.
    expect(data.pickers?.project_web).toEqual({
      changeable: { effort: true, model: true },
      connectionId: manager.session.executor?.connectionId,
      effort: "high",
      executor: EXECUTOR_IDS.codex,
      model: "",
      revision: manager.session.revision,
    });
    expect(data.pickers?.session_child).not.toHaveProperty("changeable");
    expect(data.conversations.project_web?.map(({ id }) => id)).toEqual([
      "msg-0",
      "child-session_child",
    ]);
    expect(data.conversations.project_docs).toBeUndefined();
    expect(data.projects[0]?.sessions.map(({ id }) => id).toSorted()).toEqual([
      "session_child",
      "session_home",
      "session_started",
    ]);
  });

  it("gives a conversation its queue, the running turn's id and how its read went, under the Project too", () => {
    const data = shellDataOf(live, DEFAULT_WORKSPACE_ID, [
      {
        activeTurnId: "turn_live",
        messages: [],
        queue: [{ id: "turn_q", revision: "1", text: "Then the docs" }],
        running: true,
        sessionId: "session_manager",
      },
      {
        fault: "denied",
        messages: [],
        running: false,
        sessionId: "session_home",
      },
    ]);
    expect(data.turns?.session_manager).toEqual({
      kind: "working",
      turnId: "turn_live",
    });
    expect(data.queues?.project_web).toEqual([
      { id: "turn_q", revision: "1", text: "Then the docs" },
    ]);
    expect(new Map(Object.entries(data.transcriptReads ?? {}))).toEqual(
      new Map([["session_home", "failed"]]),
    );
  });

  it("marks a busy read as refreshing, never as failed", () => {
    const data = shellDataOf(live, DEFAULT_WORKSPACE_ID, [
      {
        fault: "busy",
        messages: [],
        running: false,
        sessionId: "session_manager",
      },
    ]);
    expect(new Map(Object.entries(data.transcriptReads ?? {}))).toEqual(
      new Map([
        ["project_web", "refreshing"],
        ["session_manager", "refreshing"],
      ]),
    );
  });

  it("marks a Session with a history as loading before its first read answers, and busy when the Node turned that read away, never as having no messages", () => {
    const loading = shellDataOf(
      live,
      DEFAULT_WORKSPACE_ID,
      shownTranscripts(undefined, "session_home", true),
    );
    expect(loading.transcriptReads?.session_home).toBe("loading");
    const busy = shellDataOf(
      live,
      DEFAULT_WORKSPACE_ID,
      shownTranscripts(
        heldThroughBusy(undefined, "session_home"),
        "session_home",
        true,
      ),
    );
    expect(busy.transcriptReads?.session_home).toBe("busy");
    // A Session the Node holds no history for yet is empty, and says so.
    expect(shownTranscripts(undefined, "session_home", false)).toEqual([]);
  });

  it("shows the Node's Agents, Routines and usage when it gave them", () => {
    const data = shellDataOf(
      {
        ...live,
        agents: [
          {
            ...agentRecordOf({ homeSessionId: "session_home" }),
            projectId: "project_web",
          },
        ],
        routines: [routineOf({ event: "session.ended" })],
        usage: [
          usageResult("work", snapshotOf([windowOf({ usedPercent: 40 })])),
        ],
      },
      DEFAULT_WORKSPACE_ID,
    );
    expect(data.agents?.map(({ id }) => id)).toEqual(["agent_triage"]);
    expect(data.agentSessions?.agent_triage?.map(({ id }) => id)).toEqual([
      "session_started",
    ]);
    expect(data.usage.map(({ percent }) => percent)).toEqual([40]);
    expect(data.pickerOptions?.executors.map(({ id }) => id)).toEqual([
      EXECUTOR_IDS.claudeCode,
    ]);
  });

  it("offers a gateway's listed models in the picker", () => {
    const gateway = usageResult("gw", snapshotOf([]));
    const data = shellDataOf(
      {
        ...live,
        models: new Map([["connection_gw", ["m-1"]]]),
        usage: [
          {
            ...gateway,
            connection: { ...gateway.connection, executor: "gateway" },
          },
        ],
      },
      DEFAULT_WORKSPACE_ID,
    );
    expect(data.pickerOptions?.executors).toEqual([
      expect.objectContaining({
        id: "gateway",
        label: "AI gateway",
        models: ["m-1"],
      }),
    ]);
  });

  it.each([0, 1])(
    "shows a Session the Node runs with no containment on the host, never in the sandbox (%i messages)",
    (count) => {
      const host = entryOf({
        containment: "none",
        executor: {
          connectionId: "connection_one",
          kind: EXECUTOR_IDS.claudeCode,
        },
        id: "session_host",
        permission: "plan",
        projectId: "project_web",
        status: "idle",
      });
      // The live shell adds the Node's offer, with the protocol's permission modes, to each Workspace's data.
      const offer: PickerOffer = {
        executors: [
          {
            efforts: [],
            glyph: "alpha",
            id: EXECUTOR_IDS.claudeCode,
            label: "Claude Code",
            models: [],
            permissions: sessionPermissionModes(EXECUTOR_IDS.claudeCode),
          },
        ],
        worktrees: true,
      };
      const assembled = shellDataOf(
        { ...live, byProject: new Map([["project_web", [host]]]) },
        DEFAULT_WORKSPACE_ID,
        [
          {
            messages: Array.from({ length: count }, (_, index) => ({
              index,
              role: "user" as const,
              text: "Plan",
              truncated: false,
            })),
            running: false,
            sessionId: "session_host",
          },
        ],
      );
      const data = { ...assembled, pickerOptions: offer };
      const html = renderToStaticMarkup(
        createElement(Conversation, {
          data,
          onSend: () => {
            // The render test sends nothing.
          },
          show: { kind: "session", sessionId: "session_host" },
        }),
      );
      // The host mark's own title names the sandbox it leaves; the claim of a sandbox is the chip and the trigger's name.
      expect(html).not.toMatch(/>sandbox<|· sandbox/u);
      expect(html).toContain("on the host, Plan only. Change model and effort");
      expect(html).toContain("on the host, Plan only");
      expect(data.pickers?.session_host).toMatchObject({
        containment: "none",
        permission: "plan",
      });
    },
  );

  it("claims no sandbox for a Session the Node holds with no containment and no messages", () => {
    const held = entryOf({
      executor: {
        connectionId: "connection_one",
        kind: EXECUTOR_IDS.claudeCode,
      },
      id: "session_held",
      projectId: "project_web",
      status: "idle",
    });
    const offer: PickerOffer = {
      executors: [
        {
          efforts: [],
          glyph: "alpha",
          id: EXECUTOR_IDS.claudeCode,
          label: "Claude Code",
          models: [],
          permissions: sessionPermissionModes(EXECUTOR_IDS.claudeCode),
        },
      ],
      worktrees: true,
    };
    const assembled = shellDataOf(
      { ...live, byProject: new Map([["project_web", [held]]]) },
      DEFAULT_WORKSPACE_ID,
      [{ messages: [], running: false, sessionId: "session_held" }],
    );
    const html = renderToStaticMarkup(
      createElement(Conversation, {
        data: { ...assembled, pickerOptions: offer },
        onSend: () => {
          // The render test sends nothing.
        },
        show: { kind: "session", sessionId: "session_held" },
      }),
    );
    expect(html).not.toMatch(/>sandbox<|· sandbox/u);
    expect(html).not.toContain("On the host");
    expect(assembled.pickers?.session_held).not.toHaveProperty("containment");
  });
});
