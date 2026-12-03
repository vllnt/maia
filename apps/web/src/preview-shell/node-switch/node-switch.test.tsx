import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  NewSessionNode,
  NodeSwitcher,
  NodeSwitchProvider,
  type NodeSwitchView,
  POLLED_NOTE,
} from "./node-switch";

const LOCAL = { key: "local", label: "This machine", reachable: true };
const NODE_B = { key: "remote:node-b", label: "node-b", reachable: true };
const NODE_C = { key: "remote:node-c", label: "node-c", reachable: false };

const viewOf = (extra: Partial<NodeSwitchView> = {}): NodeSwitchView => ({
  current: { ...LOCAL, live: true },
  nodes: [LOCAL, NODE_B, NODE_C],
  onSelect: () => {
    // Nothing to pick in a static render.
  },
  ...extra,
});

const render = (node: React.ReactNode, view?: NodeSwitchView) =>
  renderToStaticMarkup(
    <NodeSwitchProvider {...(view === undefined ? {} : { value: view })}>
      {node}
    </NodeSwitchProvider>,
  );

describe("the Node switch", () => {
  it("shows nothing where the host reaches one Node", () => {
    expect(render(<NodeSwitcher />)).toBe("");
    expect(render(<NewSessionNode />)).toBe("");
  });

  it("offers every listed Node, the current one chosen, and marks one that cannot serve", () => {
    const markup = render(<NodeSwitcher />, viewOf());
    expect(markup).toContain(">Node</label>");
    expect(markup).toContain('<option value="local" selected="">');
    expect(markup).toContain('<option value="remote:node-b">node-b</option>');
    expect(markup).toContain(
      '<option value="remote:node-c">node-c (not ready)</option>',
    );
    expect(markup).not.toContain(POLLED_NOTE);
  });

  it("says a Node without live changes polls, and offers the current Node alone until the list loads", () => {
    const unlisted: NodeSwitchView = {
      current: { ...NODE_B, live: false },
      onSelect: viewOf().onSelect,
    };
    const markup = render(<NodeSwitcher />, unlisted);
    expect(markup).toContain(POLLED_NOTE);
    expect(markup.match(/<option /gu)).toHaveLength(1);
    expect(markup).toContain('value="remote:node-b" selected=""');
  });

  it("gives New Session the Node field and what the Node says of one more Session", () => {
    const markup = render(
      <NewSessionNode />,
      viewOf({ placement: ["Codex CLI: can start here (1 of 8 running)"] }),
    );
    expect(markup).toContain(">Node</label>");
    expect(markup).toContain('aria-label="Placement on this Node"');
    expect(markup).toContain("Codex CLI: can start here (1 of 8 running)");
  });

  it("says why the list or the placement did not load", () => {
    const markup = render(
      <NewSessionNode />,
      viewOf({
        listFailure: "The Node did not answer.",
        placementFailure: "This Node does not offer this read yet.",
      }),
    );
    expect(markup).toContain("The Node did not answer.");
    expect(markup).toContain("This Node does not offer this read yet.");
  });
});
