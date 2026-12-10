export {
  MAX_SHELL_BADGE_COUNT,
  setShellBadge,
  type ShellBadgeInvoke,
} from "./badge.js";
export { pickShellFolder, type ShellFolderInvoke } from "./folder.js";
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
} from "./lifecycle.js";
export {
  bindShellMenu,
  type ShellMenuBridge,
  type ShellMenuChannelOpener,
  type ShellMenuCommand,
  type ShellMenuInvoke,
  type ShellMenus,
} from "./menu.js";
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
} from "./relay.js";
export {
  createShellTransport,
  shellBridgePolicy,
  type ShellInvoke,
  type ShellNodeTarget,
  type ShellTransportOptions,
} from "./transport.js";
export {
  applyShellUpdate,
  readShellUpdateStatus,
  reportShellPageBusy,
  type ShellUpdateApplied,
  type ShellUpdateInvoke,
  type ShellUpdateStatus,
  type ShellUpdateWhen,
} from "./update.js";
