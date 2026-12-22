import { Effect } from "effect";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  Connection,
  connectPage,
  LOCAL_SHELL_NODE,
  type NodeEntry,
} from "../../connection";
import { type HostPage, PageHost } from "../../host";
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

/** The key PageHost gives the tree below it: React mounts that tree again, losing its state, when the key changes. */
const treeKeyOf = (page?: HostPage) =>
  (
    PageHost({
      children: null,
      ...(page === undefined ? {} : { page }),
    }) as ReactElement<{ readonly children: ReactElement }>
  ).props.children.key;

/** A shell page of `fake`'s Node showing `current`, as the shell's bridge gives it. */
const shellPageOn = (current: NodeEntry): HostPage => {
  const fake = fakePage(refused);
  const page = connectPage(fake.page, fake.fetch);
  return {
    ...page,
    nodes: {
      current,
      list: Effect.succeed([current]),
      runOn: (_entry, program) =>
        Effect.provideService(program, Connection, page.connection),
      select: () => {
        // The test picks no Node.
      },
    },
  };
};

describe("the tree PageHost keys by the Node", () => {
  it("mounts the tree again as a shell's page first reaches a Node and on each other Node, and keeps a browser tab's", () => {
    const before = treeKeyOf();
    expect(treeKeyOf(shellPageOn(LOCAL_SHELL_NODE))).not.toBe(before);
    const fake = fakePage(refused);
    expect(treeKeyOf(connectPage(fake.page, fake.fetch))).toBe(before);
    const other = { ...LOCAL_SHELL_NODE, key: "node_other" };
    expect(treeKeyOf(shellPageOn(other))).toBe("node_other");
    expect(treeKeyOf(shellPageOn(LOCAL_SHELL_NODE))).toBe(LOCAL_SHELL_NODE.key);
  });
});
