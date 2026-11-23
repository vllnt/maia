import type { AgentsState } from "@maiaos/client-core/records";
import type { AgentRecord } from "@maiaos/sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { HostProvider } from "../../../host/index.js";
import { makeAgent } from "../../../testing/fixture-node.js";
import { scriptedReads } from "../../../testing/scripted-reads.js";
import { answerWith } from "../../../testing/scripted-transport.js";

import { AgentListView, AgentsScreen } from "./agents.js";

const HOST = scriptedReads(answerWith({})).host;
const noop = (): void => undefined;

const PANEL: AgentRecord = {
  ...makeAgent(1),
  spec: { ...makeAgent(1).spec, name: "Panel reviewer" },
};

const WITH_HOME: AgentRecord = {
  ...makeAgent(2),
  spec: { ...makeAgent(2).spec, homeSessionId: "session_home" },
};

const DISABLED: AgentRecord = {
  ...makeAgent(3),
  revision: "2",
  state: "disabled",
};

const available = (records: readonly AgentRecord[]): AgentsState => ({
  capability: "available",
  generation: 1,
  records,
  refreshing: false,
  truncated: false,
});

const list = (
  state: AgentsState,
  actions: Partial<Parameters<typeof AgentListView>[0]> = {},
): string =>
  renderToStaticMarkup(
    <HostProvider value={HOST}>
      <AgentListView
        busy={false}
        canChat
        onChat={noop}
        onEdit={noop}
        state={state}
        {...actions}
      />
    </HostProvider>,
  );

/** The attributes of the button with this label, or undefined when there is none. */
const buttonOf = (html: string, label: string): string | undefined =>
  new RegExp(`<button aria-label="${label}"([^>]*)>`, "u").exec(html)?.[1];

describe("the Agents screen", () => {
  it("has one h1, the summary, and reads the Projects before it shows Agents", () => {
    const html = renderToStaticMarkup(
      <HostProvider value={HOST}>
        <AgentsScreen />
      </HostProvider>,
    );
    expect(html.match(/<h1>/gu)).toHaveLength(1);
    expect(html).toContain("<h1>Agents</h1>");
    expect(html).toContain("The Agents of a Project, as the Node holds them.");
    expect(html).toContain("Loading Projects…");
    expect(html).not.toContain("New Agent");
  });
});

describe("the list of Agents", () => {
  it("shows each Agent with its name, facts and instruction", () => {
    const html = list(available([PANEL]));
    expect(html).toContain("<h2>Panel reviewer</h2>");
    expect(html).toContain("<dt>State</dt><dd>active</dd>");
    expect(html).toContain("<dt>Harness</dt><dd>claude-code</dd>");
    expect(html).toContain("<dt>Placement</dt><dd>local</dd>");
    expect(html).toContain("Review pull requests.");
    expect(html).toContain('<time dateTime="2026-10-02T12:00:00.000Z">');
  });

  it("shows every Agent of the Project", () => {
    const html = list(available([PANEL, makeAgent(2)]));
    expect(html.match(/<li>/gu)).toHaveLength(2);
    expect(html).toContain("Panel reviewer");
    expect(html).toContain("Reviewer 2");
  });

  it("says a Project without Agents has none yet", () => {
    const html = list(available([]));
    expect(html).toContain("No Agents in this Project yet.");
    expect(html).not.toContain("<li>");
  });

  it("shows loading before the first answer", () => {
    const html = list({ capability: "loading", generation: 0 });
    expect(html).toContain("Loading agents…");
    expect(html).not.toContain("<button");
  });

  it.each<[AgentsState, string]>([
    [
      { capability: "unavailable", generation: 1, reason: "unavailable" },
      "Not on this Node yet",
    ],
    [{ capability: "denied", generation: 1, reason: "denied" }, "Not allowed"],
    [
      { capability: "offline", generation: 1, reason: "offline" },
      "Node not answering",
    ],
  ])(
    "shows a refused or unanswered read as its notice, with no Agent and no action",
    (state, words) => {
      const html = list(state);
      expect(html).toContain(words);
      expect(html).not.toContain("<li>");
      expect(html).not.toContain("<button");
    },
  );
});

describe("the actions of an Agent", () => {
  it("offers to edit the persona and to chat, each named for its Agent", () => {
    const html = list(available([PANEL]));
    expect(buttonOf(html, "Edit persona of Panel reviewer")).toBeDefined();
    expect(buttonOf(html, "Chat with Panel reviewer")).toBeDefined();
    expect(html).toContain(">Edit persona</button>");
    expect(html).toContain(">Chat</button>");
    expect(buttonOf(html, "Edit persona of Panel reviewer")).not.toContain(
      "disabled",
    );
    expect(buttonOf(html, "Chat with Panel reviewer")).not.toContain(
      "disabled",
    );
  });

  it("offers the home Session of an Agent that has one, in place of a new chat", () => {
    const html = list(available([WITH_HOME]));
    expect(buttonOf(html, "Open home Session of Reviewer 2")).not.toContain(
      "disabled",
    );
    expect(html).toContain(">Open home Session</button>");
    expect(html).not.toContain("Chat with Reviewer 2");
  });

  it("turns Chat off when no Workspace can run a Session, but keeps the home Session and the edit", () => {
    const html = list(available([PANEL, WITH_HOME]), { canChat: false });
    expect(buttonOf(html, "Chat with Panel reviewer")).toContain("disabled");
    expect(buttonOf(html, "Open home Session of Reviewer 2")).not.toContain(
      "disabled",
    );
    expect(buttonOf(html, "Edit persona of Panel reviewer")).not.toContain(
      "disabled",
    );
  });

  it("disables every action while one runs", () => {
    const html = list(available([PANEL, WITH_HOME]), { busy: true });
    [
      "Edit persona of Panel reviewer",
      "Chat with Panel reviewer",
      "Edit persona of Reviewer 2",
      "Open home Session of Reviewer 2",
    ].forEach((label) => {
      expect(buttonOf(html, label)).toContain("disabled");
    });
  });

  it("offers no action on a disabled Agent, which the Node would refuse", () => {
    const html = list(available([DISABLED]));
    expect(html).toContain("<dt>State</dt><dd>disabled</dd>");
    expect(html).toContain("Reviewer 3");
    expect(html).not.toContain("<button");
  });
});
