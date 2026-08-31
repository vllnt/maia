import { styled, Text } from "@tamagui/core";

const KeycapText = styled(Text, {
  backgroundColor: "$muted",
  borderColor: "$border",
  borderRadius: "$sm",
  borderWidth: 1,
  color: "$mutedForeground",
  fontFamily: "$mono",
  fontSize: 10,
  name: "MaiaKeycap",
  overflow: "hidden",
  paddingHorizontal: "$space2",
  paddingVertical: 3,
});

export function Keycap({ children }: { children: string }) {
  return <KeycapText>{children}</KeycapText>;
}
