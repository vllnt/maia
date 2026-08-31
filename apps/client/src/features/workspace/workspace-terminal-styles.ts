import { StyleSheet } from "react-native";

import {
  type ColorTokens,
  radius,
  space,
  type as typeTokens,
} from "../../ui/tokens";

const terminalBodyStyles = () => ({
  actions: {
    alignItems: "center" as const,
    flexDirection: "row" as const,
    flexWrap: "wrap" as const,
    gap: space.space1,
    justifyContent: "flex-start" as const,
  },
  advancedBinding: {
    gap: space.space2,
    maxWidth: 540,
    width: "100%" as const,
  },
  bindingBody: {
    alignItems: "flex-start" as const,
    flex: 1,
    gap: space.space2,
    justifyContent: "center" as const,
    marginHorizontal: "auto" as const,
    maxWidth: 680,
    padding: space.space4,
    width: "100%" as const,
  },
  bindingIdentity: {
    alignItems: "center" as const,
    flexDirection: "row" as const,
    gap: space.space2,
  },
});

const terminalDetachedBodyStyles = () => ({
  detachedBody: {
    alignItems: "center" as const,
    flex: 1,
    gap: space.space2,
    justifyContent: "center" as const,
    padding: space.space6,
  },
});

const terminalFrameStyles = (colors: ColorTokens) => ({
  shell: {
    backgroundColor: colors.terminalBackground,
    borderRadius: 0,
    flex: 1,
    minHeight: 0,
    overflow: "hidden" as const,
  },
  terminalControls: {
    alignItems: "center" as const,
    backgroundColor: colors.terminalBackground,
    borderColor: colors.terminalSeparator,
    borderWidth: 1,
    flexDirection: "row" as const,
    gap: space.space1,
    padding: space.space1,
    position: "absolute" as const,
    right: space.space2,
    top: space.space2,
    zIndex: 4,
  },
  viewport: { flex: 1, minHeight: 0, position: "relative" as const },
});

const terminalBindingTextStyles = (colors: ColorTokens) => ({
  bindingDetail: {
    color: colors.terminalMuted,
    fontFamily: typeTokens.mono,
    fontSize: typeTokens.caption,
    lineHeight: 20,
    maxWidth: 620,
    textAlign: "left" as const,
  },
  bindingTitle: {
    color: colors.terminalForeground,
    fontFamily: typeTokens.sans,
    fontSize: typeTokens.bodySmall,
    fontWeight: "700" as const,
    lineHeight: 18,
  },
  contractText: {
    color: colors.terminalMuted,
    fontFamily: typeTokens.mono,
    fontSize: 11,
    lineHeight: 16,
    maxWidth: 680,
    textAlign: "left" as const,
  },
});

const terminalMessageStyles = (colors: ColorTokens) => ({
  errorText: {
    color: colors.terminalWarning,
    fontFamily: typeTokens.mono,
    fontSize: typeTokens.caption,
    lineHeight: 18,
    maxWidth: 620,
    textAlign: "left" as const,
  },
  liveDetail: {
    height: 1,
    left: -10_000,
    opacity: 0,
    position: "absolute" as const,
    width: 1,
  },
});

const terminalIdentityTextStyles = (colors: ColorTokens) => ({
  status: {
    color: colors.terminalAccent,
    fontFamily: typeTokens.mono,
    fontSize: 10,
    lineHeight: 14,
    textTransform: "uppercase" as const,
  },
});

const terminalInputStyles = (colors: ColorTokens) => ({
  workspaceInput: {
    backgroundColor: colors.background,
    borderColor: colors.terminalSeparator,
    borderRadius: radius.md,
    borderWidth: 1,
    color: colors.foreground,
    fontFamily: typeTokens.mono,
    maxWidth: 540,
    minHeight: 40,
    paddingHorizontal: space.space3,
    width: "100%" as const,
  },
});

const styleCache = new WeakMap<
  ColorTokens,
  ReturnType<typeof createUncachedTerminalStyles>
>();

const createUncachedTerminalStyles = (colors: ColorTokens) =>
  StyleSheet.create({
    ...terminalInputStyles(colors),
    ...terminalBodyStyles(),
    ...terminalDetachedBodyStyles(),
    ...terminalFrameStyles(colors),
    ...terminalBindingTextStyles(colors),
    ...terminalMessageStyles(colors),
    ...terminalIdentityTextStyles(colors),
  });

export function createWorkspaceTerminalStyles(colors: ColorTokens) {
  const cached = styleCache.get(colors);
  if (cached !== undefined) return cached;
  const styles = createUncachedTerminalStyles(colors);
  styleCache.set(colors, styles);
  return styles;
}
