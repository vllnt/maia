import { styled, View } from "@tamagui/core";
import type { ReactNode } from "react";

import { semanticLabelProps } from "../atoms/semantic-accessibility";

const ShellFrame = styled(View, {
  backgroundColor: "$background",
  flex: 1,
  minHeight: 0,
  name: "MaiaApplicationShell",
});

const MainSurface = styled(View, {
  flex: 1,
  minHeight: 0,
  name: "MaiaApplicationMainSurface",
});

export function ApplicationShell({ children }: { children: ReactNode }) {
  return (
    <ShellFrame>
      <MainSurface
        {...semanticLabelProps("Maia workspace")}
        nativeID="maia-workspace"
        role="main"
      >
        {children}
      </MainSurface>
    </ShellFrame>
  );
}
