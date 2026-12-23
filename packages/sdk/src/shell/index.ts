export {
  MAX_SHELL_BADGE_COUNT,
  setShellBadge,
  type ShellBadgeInvoke,
} from "./badge/index.js";
export { pickShellFolder, type ShellFolderInvoke } from "./folder/index.js";
export {
  readShellCapabilities,
  readShellNodeLifecycle,
  reportShellReady,
  type ShellCapabilities,
  type ShellChannel,
  type ShellLifecycleInvoke,
  type ShellNodeLifecycle,
  type ShellNodeLifecycleReason,
  startShellNode,
} from "./lifecycle/index.js";
export {
  bindShellMenu,
  type ShellMenuBridge,
  type ShellMenuChannelOpener,
  type ShellMenuCommand,
  type ShellMenuInvoke,
  type ShellMenus,
} from "./menu/index.js";
export {
  listShellNodes,
  pairShellNode,
  selectShellNode,
  type ShellNodeSelectInvoke,
  type ShellNodesInvoke,
  type ShellPaired,
  type ShellPairedNode,
  type ShellPairing,
  type ShellPairInvoke,
  type ShellUnpairInvoke,
  unpairShellNode,
} from "./pairing.js";
export {
  createShellStreamRelay,
  type ShellChannelOpener,
  type ShellStreamInvoke,
} from "./relay/index.js";
export {
  createShellTransport,
  shellBridgePolicy,
  type ShellInvoke,
  type ShellNodeTarget,
  type ShellTransportOptions,
} from "./transport/index.js";
export {
  applyShellUpdate,
  readShellUpdateStatus,
  reportShellPageBusy,
  type ShellUpdateApplied,
  type ShellUpdateInvoke,
  type ShellUpdateStatus,
  type ShellUpdateWhen,
} from "./update.js";
