import type { StreamRelayEvent } from "@maiaos/sdk";
import { Channel, invoke } from "@tauri-apps/api/core";

import type { ShellBridge } from "../../connection";

/**
 * The one place the page touches the shell's own API (D-381): its command
 * call and its channel. `shell-page.ts` loads this file in a window the
 * shell marked and nowhere else, so a browser never runs it.
 */
export const shellBridge: ShellBridge = {
  command: invoke,
  localOperator: true,
  openChannel: (onEvent) => new Channel<StreamRelayEvent>(onEvent),
  projection: "desktop",
  request: invoke,
};
