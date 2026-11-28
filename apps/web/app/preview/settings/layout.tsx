import type { Metadata } from "next";
import type { ReactNode } from "react";

import { SettingsFrame } from "../../../src/preview-shell/settings";

export const metadata: Metadata = {
  description:
    "Your account, this Workspace, providers, the Node and how Maia looks.",
  title: { default: "Settings · Maia", template: "%s · Settings · Maia" },
};

/**
 * Settings, inside the shell's centre pane: the list of sections, and the
 * route of the section beside it. It brings no frame of its own.
 */
const SettingsLayout = ({ children }: { readonly children: ReactNode }) => (
  <SettingsFrame>{children}</SettingsFrame>
);

export default SettingsLayout;
