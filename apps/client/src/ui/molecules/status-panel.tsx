import { useState } from "react";

import { getVariable, styled, Text, useTheme, View } from "@tamagui/core";
import { Effect, type Layer } from "effect";

import {
  copyDisplayedError,
  type ErrorClipboard,
} from "../../platform/error-clipboard";
import { launchEffect } from "../../platform/runtime";
import {
  Button,
  Heading,
  Icon,
  type IconGlyph,
  presentationStateAccessibility,
  type PresentationStateKind,
} from "../atoms";
import { elevation, icon } from "../theme";

const statusGlyphs = {
  empty: "circleSlash",
  error: "triangleAlert",
  loading: "loaderCircle",
} as const satisfies Record<PresentationStateKind, IconGlyph>;

const PanelViewport = styled(View, {
  alignItems: "center",
  backgroundColor: "$background",
  flex: 1,
  justifyContent: "center",
  minHeight: 0,
  name: "MaiaStatusPanelViewport",
  padding: "$space4",
});

const PanelCard = styled(View, {
  alignItems: "flex-start",
  backgroundColor: "$surfaceRaised",
  borderColor: "$border",
  borderRadius: "$panel",
  borderWidth: 1,
  boxShadow: elevation.d2,
  gap: "$space3",
  maxWidth: 560,
  name: "MaiaStatusPanelCard",
  padding: "$space6",
  width: "100%",
});

const PanelHeadingRow = styled(View, {
  alignItems: "center",
  flexDirection: "row",
  gap: "$space2",
  name: "MaiaStatusPanelHeadingRow",
});

const PanelHeading = styled(Heading, {
  color: "$foreground",
  flexShrink: 1,
  fontFamily: "$body",
  fontSize: "$h5",
  fontWeight: "700",
  lineHeight: 28,
  name: "MaiaStatusPanelHeading",
});

const PanelActions = styled(View, {
  flexDirection: "row",
  flexWrap: "wrap",
  gap: "$space2",
  name: "MaiaStatusPanelActions",
});

const PanelBody = styled(Text, {
  color: "$mutedForeground",
  fontFamily: "$body",
  fontSize: "$bodySmall",
  lineHeight: 20,
  name: "MaiaStatusPanelBody",
});

export type StatusPanelProps = {
  actionLabel?: string;
  body: string;
  /** Detail the copied error text carries and the panel hides, such as a code. */
  code?: string;
  copyError?: Layer.Layer<ErrorClipboard>;
  kind: PresentationStateKind;
  onAction?: () => void;
  title: string;
};

export function useErrorCopy(
  text: string,
  copyError: StatusPanelProps["copyError"],
) {
  const [result, setResult] = useState({ feedback: "", text: "" });
  const [copying, setCopying] = useState(false);
  const copy = () => {
    if (copyError === undefined || copying) return;
    setCopying(true);
    setResult({ feedback: "", text });
    launchEffect(
      copyDisplayedError(text).pipe(
        Effect.provide(copyError),
        Effect.tap((feedback) =>
          Effect.sync(() => {
            setResult({ feedback, text });
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            setCopying(false);
          }),
        ),
      ),
    );
  };
  return {
    copy,
    copyFeedback: result.text === text ? result.feedback : "",
    copying,
  };
}

export function StatusPanel({
  actionLabel,
  body,
  code,
  copyError,
  kind,
  onAction,
  title,
}: StatusPanelProps) {
  const theme = useTheme();
  const { copy, copyFeedback, copying } = useErrorCopy(
    [title, body, code].filter((part) => part !== undefined).join("\n\n"),
    copyError,
  );
  const iconColor = getVariable(
    kind === "error" ? theme.destructive : theme.mutedForeground,
  );

  return (
    <PanelViewport {...presentationStateAccessibility(kind)}>
      <PanelCard>
        <PanelHeadingRow>
          <Icon
            color={iconColor}
            glyph={statusGlyphs[kind]}
            size={icon.large}
          />
          <PanelHeading level={1} userSelect="text">
            {title}
          </PanelHeading>
        </PanelHeadingRow>
        <PanelBody userSelect="text">{body}</PanelBody>
        {copyFeedback === "" ? null : (
          <PanelBody accessibilityLiveRegion="polite">{copyFeedback}</PanelBody>
        )}
        <PanelActions>
          {actionLabel === undefined || onAction === undefined ? null : (
            <Button onPress={onAction} variant="primary">
              {actionLabel}
            </Button>
          )}
          {copyError === undefined ? null : (
            <Button
              accessibilityLabel="Copy error"
              disabled={copying}
              onPress={copy}
              variant="ghost"
            >
              Copy error
            </Button>
          )}
        </PanelActions>
      </PanelCard>
    </PanelViewport>
  );
}
