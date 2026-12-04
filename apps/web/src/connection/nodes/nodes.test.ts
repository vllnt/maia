import { describe, expect, it } from "vitest";

import { LOCAL_SHELL_NODE, makeNodeSwitch, type NodeEntry } from "./nodes";

const NODE_B: NodeEntry = {
  key: "remote:node-b",
  label: "node-b",
  live: false,
  reachable: true,
  route: { kind: "shell", target: "remote:node-b" },
};

/** A switch whose pages name the Node they reach, with every open counted. */
const switchOf = () => {
  const opened: string[] = [];
  const nodes = makeNodeSwitch(LOCAL_SHELL_NODE, (entry) => {
    opened.push(entry.key);
    return { reaches: entry.route };
  });
  return { nodes, opened };
};

describe("the page's Node switch", () => {
  it("opens on the first Node and makes its page on first use", () => {
    const { nodes, opened } = switchOf();
    expect(nodes.current()).toBe(LOCAL_SHELL_NODE);
    expect(opened).toStrictEqual([]);
    expect(nodes.pageOf(nodes.current())).toStrictEqual({
      reaches: { kind: "shell", target: "local" },
    });
  });

  it("gives each Node its own page and reuses it at the next pick", () => {
    const { nodes, opened } = switchOf();
    const local = nodes.pageOf(LOCAL_SHELL_NODE);
    nodes.select(NODE_B);
    const remote = nodes.pageOf(nodes.current());
    expect(remote).toStrictEqual({
      reaches: { kind: "shell", target: "remote:node-b" },
    });
    expect(remote).not.toBe(local);
    nodes.select(LOCAL_SHELL_NODE);
    expect(nodes.pageOf(nodes.current())).toBe(local);
    nodes.select(NODE_B);
    expect(nodes.pageOf(nodes.current())).toBe(remote);
    expect(opened).toStrictEqual(["local", "remote:node-b"]);
  });

  it("tells its listeners at a pick of another Node, and not at a pick of the current one", () => {
    const { nodes } = switchOf();
    const told: string[] = [];
    const leave = nodes.subscribe(() => {
      told.push(nodes.current().key);
    });
    nodes.select({ ...LOCAL_SHELL_NODE });
    nodes.select(NODE_B);
    leave();
    nodes.select(LOCAL_SHELL_NODE);
    expect(told).toStrictEqual(["remote:node-b"]);
    expect(nodes.current()).toBe(LOCAL_SHELL_NODE);
  });
});
