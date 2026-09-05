import { StyleSheet } from "react-native";

import {
  type ColorTokens,
  radius,
  space,
  type as typeTokens,
} from "../../ui/tokens";

const createFrameStyles = (colors: ColorTokens) =>
  StyleSheet.create({
    brandMark: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radius.md,
      height: 32,
      justifyContent: "center",
      width: 32,
    },
    header: {
      alignItems: "center",
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      gap: space.space3,
      minHeight: 64,
      paddingHorizontal: space.space4,
    },
    headerCopy: { flex: 1, minWidth: 0 },
    safeArea: { backgroundColor: colors.background, flex: 1 },
    shell: { backgroundColor: colors.background, flex: 1, minHeight: 0 },
  });

const createHeaderTextStyles = (colors: ColorTokens) =>
  StyleSheet.create({
    statusText: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
      fontWeight: "600",
      lineHeight: 16,
    },
    subtitle: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
      lineHeight: 16,
    },
    title: { color: colors.foreground, fontSize: typeTokens.h6 },
    workspaceContextDetail: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
      lineHeight: 16,
    },
    workspaceContextTitle: {
      color: colors.foreground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
      fontWeight: "700",
      lineHeight: 16,
    },
  });

const createStatusStyles = (colors: ColorTokens) =>
  StyleSheet.create({
    statusDot: { borderRadius: radius.full, height: 8, width: 8 },
    statusDotReady: { backgroundColor: colors.statusPositiveForeground },
    statusDotUnavailable: { backgroundColor: colors.mutedForeground },
    statusGroup: {
      alignItems: "flex-end",
      flexShrink: 1,
      gap: space.space1,
    },
    statusPill: {
      alignItems: "center",
      backgroundColor: colors.muted,
      borderRadius: radius.full,
      flexDirection: "row",
      gap: space.space2,
      paddingHorizontal: space.space3,
      paddingVertical: space.space2,
    },
  });

const createWorkspaceContextStyles = (colors: ColorTokens) =>
  StyleSheet.create({
    workspaceContext: {
      alignItems: "center",
      backgroundColor: colors.surfaceInset,
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      flexWrap: "wrap",
      gap: space.space3,
      paddingHorizontal: space.space4,
      paddingVertical: space.space2,
    },
    workspaceContextUnavailable: {
      backgroundColor: colors.surfaceInset,
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      gap: space.space1,
      paddingHorizontal: space.space4,
      paddingVertical: space.space2,
    },
    workspaceFocusActions: {
      alignItems: "center",
      flexDirection: "row",
      flexWrap: "wrap",
      gap: space.space2,
    },
  });

const createEmptyStyles = (colors: ColorTokens) =>
  StyleSheet.create({
    emptyBody: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.body,
      lineHeight: 24,
      maxWidth: 460,
      textAlign: "center",
    },
    emptyState: {
      alignItems: "center",
      flex: 1,
      gap: space.space2,
      justifyContent: "center",
      minHeight: 320,
    },
    emptyTitle: { color: colors.foreground },
  });

const createMessageFrameStyles = (colors: ColorTokens) =>
  StyleSheet.create({
    assistantMessage: { alignSelf: "flex-start" },
    message: {
      backgroundColor: colors.surfaceRaised,
      borderColor: colors.border,
      borderRadius: radius.lg,
      borderWidth: 1,
      gap: space.space1,
      maxWidth: 720,
      padding: space.space3,
    },
    statusMessage: { backgroundColor: colors.surfaceInset },
    userMessage: {
      alignSelf: "flex-end",
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    userMessageText: { color: colors.primaryForeground },
  });

const createMessageTextStyles = (colors: ColorTokens) =>
  StyleSheet.create({
    messageRole: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
      fontWeight: "700",
      lineHeight: 16,
      textTransform: "uppercase",
    },
    messageText: {
      color: colors.foreground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.body,
      lineHeight: 24,
    },
    transcript: { flex: 1, minHeight: 0 },
    transcriptContent: {
      flexGrow: 1,
      gap: space.space3,
      paddingHorizontal: space.space4,
      paddingVertical: space.space6,
    },
  });

const createComposerStyles = (colors: ColorTokens) =>
  StyleSheet.create({
    bottomArea: {
      alignItems: "center",
      gap: space.space3,
      paddingBottom: space.space4,
      paddingHorizontal: space.space4,
    },
    composer: {
      alignItems: "flex-end",
      backgroundColor: colors.surfaceRaised,
      borderColor: colors.border,
      borderRadius: radius.lg,
      borderWidth: 1,
      flexDirection: "row",
      gap: space.space2,
      maxWidth: 780,
      padding: space.space2,
      width: "100%",
    },
  });

const createComposerTextStyles = (colors: ColorTokens) =>
  StyleSheet.create({
    composerInput: {
      color: colors.foreground,
      flex: 1,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.body,
      lineHeight: 22,
      maxHeight: 112,
      minHeight: 44,
      paddingHorizontal: space.space2,
      paddingVertical: space.space2,
    },
    errorText: {
      color: colors.destructive,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.bodySmall,
      lineHeight: 20,
      maxWidth: 780,
      textAlign: "center",
    },
    noticeText: {
      color: colors.primary,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.bodySmall,
      lineHeight: 20,
      maxWidth: 780,
      textAlign: "center",
    },
  });

const createDockStyles = (colors: ColorTokens) =>
  StyleSheet.create({
    dockButton: {
      alignItems: "center",
      backgroundColor: colors.secondary,
      borderRadius: radius.full,
      height: 44,
      justifyContent: "center",
      width: 44,
    },
    microphoneButton: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radius.full,
      height: 56,
      justifyContent: "center",
      width: 56,
    },
    microphoneButtonActive: { opacity: 0.82 },
    realtimeState: { minWidth: 72 },
  });

const createDockTextStyles = (colors: ColorTokens) =>
  StyleSheet.create({
    realtimeStateText: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
      lineHeight: 16,
      textTransform: "capitalize",
    },
    voiceDock: {
      alignItems: "center",
      backgroundColor: colors.surfaceRaised,
      borderColor: colors.border,
      borderRadius: radius.full,
      borderWidth: 1,
      flexDirection: "row",
      gap: space.space3,
      paddingHorizontal: space.space3,
      paddingVertical: space.space2,
    },
  });

const createConfirmationFrameStyles = (colors: ColorTokens) =>
  StyleSheet.create({
    confirmation: {
      backgroundColor: colors.surfaceRaised,
      borderColor: colors.border,
      borderRadius: radius.lg,
      borderWidth: 1,
      gap: space.space3,
      maxWidth: 560,
      padding: space.space6,
      width: "90%",
    },
    confirmationActions: {
      flexDirection: "row",
      gap: space.space2,
      justifyContent: "flex-end",
    },
    confirmationTitle: { color: colors.foreground },
  });

const createConfirmationTextStyles = (colors: ColorTokens) =>
  StyleSheet.create({
    confirmationBody: {
      color: colors.foreground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.body,
      lineHeight: 24,
      padding: space.space3,
    },
    confirmationBodyScroll: {
      backgroundColor: colors.surfaceInset,
      borderRadius: radius.md,
      maxHeight: 240,
    },
    confirmationHint: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.bodySmall,
      lineHeight: 20,
    },
  });

const createConfirmationOverlayStyles = (colors: ColorTokens) =>
  StyleSheet.create({
    confirmationScrim: {
      alignItems: "center",
      backgroundColor: colors.overlayScrim,
      bottom: 0,
      justifyContent: "center",
      left: 0,
      position: "absolute",
      right: 0,
      top: 0,
    },
  });

const createUncachedStyles = (colors: ColorTokens) => ({
  ...createComposerStyles(colors),
  ...createComposerTextStyles(colors),
  ...createConfirmationFrameStyles(colors),
  ...createConfirmationOverlayStyles(colors),
  ...createConfirmationTextStyles(colors),
  ...createDockStyles(colors),
  ...createDockTextStyles(colors),
  ...createEmptyStyles(colors),
  ...createFrameStyles(colors),
  ...createHeaderTextStyles(colors),
  ...createMessageFrameStyles(colors),
  ...createMessageTextStyles(colors),
  ...createStatusStyles(colors),
  ...createWorkspaceContextStyles(colors),
});

const styleCache = new WeakMap<
  ColorTokens,
  ReturnType<typeof createUncachedStyles>
>();

export const createVoiceSessionStyles = (colors: ColorTokens) => {
  const cached = styleCache.get(colors);
  if (cached !== undefined) return cached;
  const styles = createUncachedStyles(colors);
  styleCache.set(colors, styles);
  return styles;
};

export type VoiceSessionStyles = ReturnType<typeof createVoiceSessionStyles>;
