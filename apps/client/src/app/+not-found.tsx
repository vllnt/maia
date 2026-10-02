import { router } from "expo-router";

import { InlineState } from "../ui/molecules";

export default function NotFoundRoute() {
  return (
    <InlineState
      action={{
        label: "Go home",
        onPress: () => {
          router.replace("/");
        },
      }}
      text="This page doesn’t exist."
    />
  );
}
