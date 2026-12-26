/**
 * The two files that start the Node, for tooling that runs before the Node is
 * built. `services/node/src/bundle/names.ts` holds the same names for
 * the Node's own code, and `services/node/scripts/bundle/node-bundle-names.test.mjs`
 * fails if the two differ.
 */
export const nodeBundleFiles = Object.freeze({
  launcher: "maia-node.mjs",
  main: "maia-node-main.mjs",
});
