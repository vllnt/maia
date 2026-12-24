export type { CliVersionResult } from "./commands.js";
export { currentOptionSpellings } from "./deprecated.js";
export {
  CLI_CONTRACT,
  type CliHelpNode,
  type CliHelpNodeResult,
  type CliHelpResult,
  type CliHelpTreeResult,
  createHelpTree,
  createNodeHelp,
  formatNodeHelp,
  formatRootHelp,
  leafExample,
  usageHint,
} from "./help.js";
export type {
  GroupRow,
  LeafGate,
  LeafRow,
  LeafRunner,
  RunnerReference,
  TreeFragment,
  TreeLeafKind,
  TreeOperation,
} from "./row/index.js";
export { suggestPaths, unknownPathMessage } from "./suggest.js";
export {
  commandTree,
  createTreeDigest,
  findNode,
  isNodeBacked,
  TREE_FRAGMENTS,
  TREE_SECTIONS,
  type TreeAvailability,
  type TreeLeafForm,
  type TreeNode,
  treeNodes,
  treeUsages,
  usagePath,
} from "./tree.js";
export {
  exampleFor,
  type LeafRoute,
  parseUsage,
  REFERENCE_PLACEHOLDER,
  REFERENCE_USAGE,
  ROUTE_ARGUMENT,
  type TreeArgument,
  type TreeForm,
} from "./usage/index.js";
