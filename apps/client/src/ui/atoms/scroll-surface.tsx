import { styled } from "@tamagui/core";
import { ScrollView } from "react-native";

// Native scrolling owns gesture, momentum, and virtualization semantics. The
// Tamagui wrapper keeps that platform boundary inside Maia's design layer.
export const ScrollSurface = styled(ScrollView, {
  name: "MaiaScrollSurface",
});
