import { lazy, Suspense } from "react";

import { Text, View } from "@tamagui/core";

import type { TerminalRendererProps } from "./renderer";

const LazyTerminalXtermRenderer = lazy(async () => {
  const module = await import("./xterm-renderer.web");
  return { default: module.TerminalXtermRenderer };
});

export function TerminalRenderer(props: TerminalRendererProps) {
  return (
    <Suspense
      fallback={
        <View
          style={{
            alignItems: "center",
            backgroundColor: props.colors.terminalBackground,
            flex: 1,
            justifyContent: "center",
          }}
        >
          <Text style={{ color: props.colors.terminalMuted }}>
            Loading bounded terminal renderer…
          </Text>
        </View>
      }
    >
      <LazyTerminalXtermRenderer {...props} />
    </Suspense>
  );
}
