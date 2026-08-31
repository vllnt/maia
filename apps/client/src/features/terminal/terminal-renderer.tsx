import { Text, View } from "@tamagui/core";

import type { ColorTokens } from "../../ui/tokens";

import type { TerminalOutputBatch } from "./use-terminal-session";

export type TerminalRendererProps = {
  readonly colors: ColorTokens;
  readonly inputEnabled: boolean;
  readonly onData: (data: string) => void;
  readonly onResize: (size: { columns: number; rows: number }) => void;
  readonly onTitleChange: (title: string) => void;
  readonly output?: TerminalOutputBatch;
  readonly title: string;
};

export function TerminalRenderer({ colors, title }: TerminalRendererProps) {
  return (
    <View
      style={{
        alignItems: "center",
        backgroundColor: colors.terminalBackground,
        flex: 1,
        justifyContent: "center",
      }}
    >
      <Text style={{ color: colors.terminalMuted }}>
        {title} is available only in the connected Maia Desktop webview.
      </Text>
    </View>
  );
}
