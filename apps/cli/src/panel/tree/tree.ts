const panel = () => import("../index.js");

/** The local web panel of this machine's Node, paired as an operator. */
export const PANEL_TREE = {
  groups: [["panel", "Open this Node's local web panel."]],
  leaves: [
    [
      "panel open ([--command-id <id>] [--origin <url>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["node.pairing.preview", "node.pairing.confirm"],
      "Pair the panel as an operator; open it, or print its --origin link.",
      { kind: "two-phase", remote: false, run: [panel, "runPanelOpen"] },
    ],
  ],
} as const;
