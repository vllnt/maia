import { createElement } from "react";

import { registerRootComponent, requireNativeView } from "expo";
import type { ViewProps } from "react-native";

/**
 * The shell's one view (`modules/maia-shell`): a web view that loads the web
 * UI's static export from `maia://app/` and answers its bridge. The shell
 * draws nothing of its own; every screen is apps/web's (D-381).
 */
const shellView = requireNativeView<ViewProps>("MaiaShell");

const FULL = { flex: 1 } as const;

registerRootComponent(() => createElement(shellView, { style: FULL }));
