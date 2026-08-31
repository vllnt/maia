import { styled } from "@tamagui/core";
import { TextInput } from "react-native";

// React Native owns IME and selection behavior. Tamagui remains responsible
// for every visual value applied by consumers of this boundary.
export const TextField = styled(TextInput, {
  name: "MaiaTextField",
});
