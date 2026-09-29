import { StyleSheet } from "react-native";

import {
  type ColorTokens,
  radius,
  space,
  type as typeTokens,
} from "../../ui/tokens";

import type { VoiceCockpitLayout } from "./voice-cockpit-layout";

const createFrameStyles = (colors: ColorTokens, layout: VoiceCockpitLayout) =>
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
      alignItems: layout === "compact" ? "stretch" : "center",
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: layout === "compact" ? "column" : "row",
      gap: layout === "compact" ? space.space2 : space.space3,
      minHeight: 64,
      paddingHorizontal: layout === "compact" ? space.space3 : space.space4,
      paddingVertical: layout === "compact" ? space.space3 : 0,
    },
    headerCopy: {
      flex: layout === "compact" ? 0 : 1,
      minWidth: 0,
      width: layout === "compact" ? "100%" : undefined,
    },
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

const createStatusStyles = (colors: ColorTokens, layout: VoiceCockpitLayout) =>
  StyleSheet.create({
    statusDot: { borderRadius: radius.full, height: 8, width: 8 },
    statusDotReady: { backgroundColor: colors.statusPositiveForeground },
    statusDotUnavailable: { backgroundColor: colors.mutedForeground },
    statusGroup: {
      alignItems: layout === "compact" ? "center" : "flex-end",
      flexDirection: layout === "compact" ? "row" : "column",
      flexShrink: 1,
      flexWrap: "wrap",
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

const createWorkspaceContextStyles = (
  colors: ColorTokens,
  layout: VoiceCockpitLayout,
) =>
  StyleSheet.create({
    workspaceContext: {
      alignItems: layout === "compact" ? "stretch" : "center",
      backgroundColor: colors.surfaceInset,
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: layout === "compact" ? "column" : "row",
      flexWrap: "wrap",
      gap: layout === "compact" ? space.space2 : space.space3,
      paddingHorizontal: layout === "compact" ? space.space3 : space.space4,
      paddingVertical: space.space2,
    },
    workspaceContextUnavailable: {
      backgroundColor: colors.surfaceInset,
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      gap: space.space1,
      paddingHorizontal: layout === "compact" ? space.space3 : space.space4,
      paddingVertical: space.space2,
    },
  });

const createEmptyStyles = (colors: ColorTokens, layout: VoiceCockpitLayout) =>
  StyleSheet.create({
    emptyBody: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.bodySmall,
      lineHeight: 20,
      maxWidth: 480,
      textAlign: "left",
    },
    emptyState: {
      alignItems: "flex-start",
      flex: 1,
      gap: space.space2,
      justifyContent: "flex-start",
      minHeight: layout === "compact" ? 80 : 96,
    },
    emptyTitle: {
      color: colors.foreground,
      fontSize: typeTokens.h5,
      fontWeight: "600",
    },
  });

const createMessageFrameStyles = (
  colors: ColorTokens,
  layout: VoiceCockpitLayout,
) =>
  StyleSheet.create({
    assistantMessage: { alignSelf: "flex-start" },
    message: {
      backgroundColor: colors.controlQuiet,
      borderColor: colors.controlQuiet,
      borderRadius: radius.lg,
      borderWidth: 1,
      gap: space.space1,
      maxWidth: layout === "compact" ? "94%" : 720,
      padding: space.space3,
    },
    statusMessage: { backgroundColor: colors.surfaceInset },
    userMessage: {
      alignSelf: "flex-end",
      backgroundColor: colors.surfaceInset,
      borderColor: colors.surfaceInset,
    },
    userMessageText: { color: colors.foreground },
  });

const createMessageTextStyles = (
  colors: ColorTokens,
  layout: VoiceCockpitLayout,
) =>
  StyleSheet.create({
    messageRole: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
      fontWeight: "600",
      lineHeight: 16,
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
      paddingHorizontal: layout === "compact" ? space.space3 : space.space4,
      paddingVertical: layout === "compact" ? space.space4 : space.space6,
    },
  });

const createComposerStyles = (
  colors: ColorTokens,
  layout: VoiceCockpitLayout,
) =>
  StyleSheet.create({
    bottomArea: {
      alignItems: "center",
      gap: layout === "compact" ? space.space2 : space.space3,
      paddingBottom: layout === "compact" ? space.space3 : space.space4,
      paddingHorizontal: layout === "compact" ? space.space3 : space.space4,
    },
    composer: {
      alignItems: layout === "compact" ? "stretch" : "flex-end",
      backgroundColor: colors.surfaceRaised,
      borderColor: colors.border,
      borderRadius: radius.lg,
      borderWidth: 1,
      flexDirection: layout === "compact" ? "column" : "row",
      gap: space.space2,
      maxWidth: 780,
      padding: space.space2,
      width: "100%",
    },
    composerAction: {
      width: layout === "compact" ? "100%" : undefined,
    },
  });

const createComposerInputStyles = (
  colors: ColorTokens,
  layout: VoiceCockpitLayout,
) =>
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
      width: layout === "compact" ? "100%" : undefined,
    },
    managedConversation: {
      gap: space.space3,
      padding: space.space4,
      width: "100%",
    },
    managedInput: {
      color: colors.foreground,
      minHeight: 80,
      width: "100%",
    },
  });

const createComposerFeedbackStyles = (colors: ColorTokens) =>
  StyleSheet.create({
    errorText: {
      color: colors.errorForeground,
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
      height: 44,
      justifyContent: "center",
      width: 44,
    },
    microphoneButtonActive: { opacity: 0.82 },
    realtimeState: { maxWidth: 120, minWidth: 96 },
  });

const createDockTextStyles = (colors: ColorTokens) =>
  StyleSheet.create({
    realtimeStateText: {
      color: colors.mutedForeground,
      fontFamily: typeTokens.sans,
      fontSize: typeTokens.caption,
      lineHeight: 16,
      textAlign: "center",
    },
    voiceDock: {
      alignItems: "center",
      flexDirection: "row",
      gap: space.space3,
      paddingHorizontal: space.space3,
      paddingVertical: space.space2,
    },
  });

const createConfirmationFrameStyles = (
  colors: ColorTokens,
  layout: VoiceCockpitLayout,
) =>
  StyleSheet.create({
    confirmation: {
      backgroundColor: colors.surfaceRaised,
      borderColor: colors.border,
      borderRadius: radius.lg,
      borderWidth: 1,
      gap: space.space3,
      maxHeight: "90%",
      maxWidth: 560,
      padding: layout === "compact" ? space.space4 : space.space6,
      width: "90%",
    },
    confirmationActions: {
      flexDirection: layout === "compact" ? "column" : "row",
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
      flexShrink: 1,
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

const createUncachedStyles = (
  colors: ColorTokens,
  layout: VoiceCockpitLayout,
) => ({
  ...createComposerFeedbackStyles(colors),
  ...createComposerInputStyles(colors, layout),
  ...createComposerStyles(colors, layout),
  ...createConfirmationFrameStyles(colors, layout),
  ...createConfirmationOverlayStyles(colors),
  ...createConfirmationTextStyles(colors),
  ...createDockStyles(colors),
  ...createDockTextStyles(colors),
  ...createEmptyStyles(colors, layout),
  ...createFrameStyles(colors, layout),
  ...createHeaderTextStyles(colors),
  ...createMessageFrameStyles(colors, layout),
  ...createMessageTextStyles(colors, layout),
  ...createStatusStyles(colors, layout),
  ...createWorkspaceContextStyles(colors, layout),
});

type UncachedVoiceSessionStyles = ReturnType<typeof createUncachedStyles>;

const styleCache = new WeakMap<
  ColorTokens,
  Map<VoiceCockpitLayout, UncachedVoiceSessionStyles>
>();

export const createVoiceSessionStyles = (
  colors: ColorTokens,
  layout: VoiceCockpitLayout,
): UncachedVoiceSessionStyles => {
  const colorsCache =
    styleCache.get(colors) ??
    new Map<VoiceCockpitLayout, UncachedVoiceSessionStyles>();
  styleCache.set(colors, colorsCache);
  const cached = colorsCache.get(layout);
  if (cached !== undefined) return cached;
  const styles = createUncachedStyles(colors, layout);
  colorsCache.set(layout, styles);
  return styles;
};

export type VoiceSessionStyles = ReturnType<typeof createVoiceSessionStyles>;
