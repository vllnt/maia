import { useState } from "react";

import { getVariable, styled, Text, useTheme, View } from "@tamagui/core";
import { Effect, type Layer } from "effect";
import { CircleSlash2, LoaderCircle, TriangleAlert } from "lucide-react-native";

import {
  copyDisplayedError,
  type ErrorClipboard,
} from "../../platform/error-clipboard";
import { Button } from "../atoms/button";
import { Heading } from "../atoms/heading";
import {
  presentationStateAccessibility,
  type PresentationStateKind,
} from "../atoms/presentation-state-accessibility";
import { icon } from "../tokens";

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
  borderRadius: "$lg",
  borderWidth: 1,
  gap: "$space3",
  maxWidth: 560,
  name: "MaiaStatusPanelCard",
  padding: "$space6",
  shadowColor: "$shadow",
  shadowOffset: { height: 12, width: 0 },
  shadowOpacity: 1,
  shadowRadius: 32,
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
    void Effect.runPromise(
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
  copyError,
  kind,
  onAction,
  title,
}: StatusPanelProps) {
  const theme = useTheme();
  const { copy, copyFeedback, copying } = useErrorCopy(
    `${title}\n\n${body}`,
    copyError,
  );
  const Icon =
    kind === "error"
      ? TriangleAlert
      : kind === "loading"
        ? LoaderCircle
        : CircleSlash2;
  const iconColor = getVariable(
    kind === "error" ? theme.destructive : theme.mutedForeground,
  );

  return (
    <PanelViewport {...presentationStateAccessibility(kind)}>
      <PanelCard>
        <PanelHeadingRow>
          <Icon
            aria-hidden
            color={iconColor}
            size={icon.large}
            strokeWidth={icon.strokeWidth}
          />
          <PanelHeading level={1} userSelect="text">
            {title}
          </PanelHeading>
        </PanelHeadingRow>
        <PanelBody userSelect="text">{body}</PanelBody>
        {copyError === undefined ? null : (
          <Button
            accessibilityLabel="Copy error"
            disabled={copying}
            onPress={copy}
          >
            Copy error
          </Button>
        )}
        {copyFeedback === "" ? null : (
          <PanelBody accessibilityLiveRegion="polite">{copyFeedback}</PanelBody>
        )}
        {actionLabel === undefined || onAction === undefined ? null : (
          <Button onPress={onAction} variant="primary">
            {actionLabel}
          </Button>
        )}
      </PanelCard>
    </PanelViewport>
  );
}
