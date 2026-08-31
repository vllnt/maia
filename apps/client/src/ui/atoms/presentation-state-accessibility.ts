import type { ViewProps } from "react-native";

export type PresentationStateKind = "empty" | "error" | "loading";

const ariaBusyProperty = "aria-busy" as const;

export function presentationStateAccessibility(
  kind: PresentationStateKind,
): Pick<
  ViewProps,
  "accessibilityLiveRegion" | "accessibilityState" | "aria-busy" | "role"
> {
  if (kind === "error") {
    return {
      accessibilityLiveRegion: "assertive",
      role: "alert",
    };
  }
  if (kind === "loading") {
    return {
      accessibilityLiveRegion: "polite",
      accessibilityState: { busy: true },
      [ariaBusyProperty]: true,
      role: "status",
    };
  }
  return {
    accessibilityLiveRegion: "polite",
    role: "status",
  };
}
