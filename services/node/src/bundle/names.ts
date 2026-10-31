/**
 * The two files that start the Node. The launcher is what runs (`bin`, the
 * unit's ExecStart, the release manifest's application); it enables Node's
 * compile cache and then imports the bundle beside it, which holds the code.
 * A release ships both or neither.
 */
export const NODE_BUNDLE_FILES = {
  launcher: "maia-node.mjs",
  main: "maia-node-main.mjs",
} as const;
