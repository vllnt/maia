import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  NodeSwitchProvider,
  type NodeSwitchView,
  PageNode,
} from "../node-switch";
import { PREVIEW_DATA } from "../testing/workspace";

import { Rail } from "./rail";

const LOCAL = { key: "local", label: "This machine", reachable: true };

const VIEW: NodeSwitchView = {
  current: { ...LOCAL, live: true },
  nodes: [LOCAL, { key: "remote:node-b", label: "node-b", reachable: true }],
  onSelect: () => {
    // Nothing to pick in a static render.
  },
};

describe("the rail", () => {
  it("holds no Node select, where the host reaches several Nodes: the choice lives in page headers and create flows", () => {
    const rail = renderToStaticMarkup(
      <NodeSwitchProvider value={VIEW}>
        <Rail projects={PREVIEW_DATA.projects} />
      </NodeSwitchProvider>,
    );
    expect(rail).toContain('aria-label="Workspace"');
    expect(rail).not.toContain("<select");
    expect(rail).not.toContain("node-b");
    // The same view gives a page header its select.
    expect(
      renderToStaticMarkup(
        <NodeSwitchProvider value={VIEW}>
          <PageNode />
        </NodeSwitchProvider>,
      ),
    ).toContain("<select");
  });
});
