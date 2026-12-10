import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  NewSessionNode,
  NodeSwitchProvider,
  type NodeSwitchView,
  PageNode,
  POLLED_NOTE,
} from "./node-switch";

const LOCAL = { key: "local", label: "This machine", reachable: true };
const NODE_B = { key: "remote:node-b", label: "node-b", reachable: true };
const NODE_C = { key: "remote:node-c", label: "node-c", reachable: false };

const nothing = () => {
  // Nothing to pair or remove in a static render.
};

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
    expect(render(<PageNode />)).toBe("");
    expect(render(<NewSessionNode />)).toBe("");
  });

  it("offers every listed Node in a page's header, the current one chosen, and marks one that cannot serve", () => {
    const markup = render(<PageNode />, viewOf());
    expect(markup).toContain(">Machine</label>");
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
    const markup = render(<PageNode />, unlisted);
    expect(markup).toContain(POLLED_NOTE);
    expect(markup.match(/<option /gu)).toHaveLength(1);
    expect(markup).toContain('value="remote:node-b" selected=""');
  });

  it("gives New Session a Run on field and what the Node says of one more Session", () => {
    const markup = render(
      <NewSessionNode />,
      viewOf({ placement: ["Codex CLI: can start here (1 of 8 running)"] }),
    );
    expect(markup).toContain(">Run on</label>");
    expect(markup).toContain('aria-label="Placement on this Node"');
    expect(markup).toContain("Codex CLI: can start here (1 of 8 running)");
  });

  it("offers removing the current Node and pairing another only where the host pairs", () => {
    expect(render(<PageNode />, viewOf())).not.toContain("Pair another Node");
    const pairs = viewOf({
      pairing: {
        failure: "The pairing code has expired.",
        onPair: nothing,
        onRemove: nothing,
        pending: false,
      },
    });
    const markup = render(<PageNode />, pairs);
    expect(markup).toContain("Remove this Node");
    expect(markup).toContain("<summary");
    expect(markup).toContain("Pair another Node");
    expect(markup).toContain('data-testid="pair-form"');
    expect(markup).toContain("The pairing code has expired.");
    // New Session picks a Node; the header alone pairs.
    expect(render(<NewSessionNode />, pairs)).not.toContain(
      "Pair another Node",
    );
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
