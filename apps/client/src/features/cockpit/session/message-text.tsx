import { useMemo } from "react";

import { Text, View } from "@tamagui/core";

import { type InlineSpan, markdownBlocks } from "./markdown";

/**
 * Keys by position in one parse: blocks and spans never reorder within a
 * message, and a changed message parses again.
 */
const positioned = <TValue,>(values: readonly TValue[]) =>
  values.map((value, position) => ({ key: `p${String(position)}`, value }));

function Spans({ spans }: { readonly spans: readonly InlineSpan[] }) {
  return positioned(spans).map(({ key, value: span }) => (
    <Text
      key={key}
      {...(span.code === true
        ? { backgroundColor: "$surfaceInset", fontFamily: "$mono" }
        : {})}
      {...(span.strong === true ? { fontWeight: "600" } : {})}
    >
      {span.text}
    </Text>
  ));
}

/** A monospace block: code, a command line or its output. */
export function MonoBlock({
  children,
  label,
}: {
  readonly children: string;
  readonly label?: string;
}) {
  return (
    <View
      backgroundColor="$surfaceInset"
      borderRadius="$label"
      paddingHorizontal="$space3"
      paddingVertical="$space2"
      {...(label === undefined ? {} : { "aria-label": label })}
    >
      <Text
        color="$foreground"
        fontFamily="$mono"
        fontSize="$meta"
        lineHeight="$meta"
        userSelect="text"
      >
        {children}
      </Text>
    </View>
  );
}

/**
 * An agent message as text nodes: the Markdown subset from `markdown.ts`.
 * No HTML is ever produced, so markup in a message shows as typed.
 */
export function MessageText({
  muted = false,
  text,
}: {
  readonly muted?: boolean;
  readonly text: string;
}) {
  const blocks = useMemo(() => markdownBlocks(text), [text]);
  const color = muted ? "$mutedForeground" : "$foreground";
  return (
    <View gap="$space2">
      {positioned(blocks).map(({ key, value: block }) => {
        if (block.kind === "code")
          return <MonoBlock key={key}>{block.text}</MonoBlock>;
        return (
          <Text
            color={color}
            fontSize={block.kind === "heading" ? "$body" : "$control"}
            fontWeight={block.kind === "heading" ? "600" : "400"}
            key={key}
            lineHeight="$control"
            userSelect="text"
          >
            {block.kind === "item" ? `${block.marker} ` : ""}
            <Spans spans={block.spans} />
          </Text>
        );
      })}
    </View>
  );
}
