import { useState } from "react";

import { Text, View } from "@tamagui/core";
import { Effect } from "effect";

import {
  browserErrorClipboardLayer,
  ErrorClipboard,
} from "../../../platform/error-clipboard";
import { launchEffect } from "../../../platform/runtime";
import { Button, semanticLabelProps } from "../../../ui/atoms";

const copyText = (text: string) =>
  Effect.gen(function* () {
    const clipboard = yield* ErrorClipboard;
    yield* clipboard.writeText(text);
    return "Copied";
  }).pipe(
    Effect.catch(() =>
      Effect.succeed("Could not copy; select the command and copy it."),
    ),
    Effect.provide(browserErrorClipboardLayer),
  );

/** A terminal command a person runs themselves, selectable and copyable. */
export function CommandLine({ command }: { readonly command: string }) {
  const [feedback, setFeedback] = useState("");
  return (
    <View
      alignItems="center"
      flexDirection="row"
      flexWrap="wrap"
      gap="$space2"
      {...semanticLabelProps(`Command ${command}`)}
    >
      <Text
        backgroundColor="$surfaceInset"
        borderRadius="$label"
        color="$foreground"
        fontFamily="$mono"
        fontSize="$meta"
        paddingHorizontal="$space2"
        paddingVertical="$space1"
        userSelect="text"
      >
        {command}
      </Text>
      <Button
        accessibilityLabel={`Copy ${command}`}
        onPress={() => {
          launchEffect(
            copyText(command).pipe(
              Effect.tap((result) =>
                Effect.sync(() => {
                  setFeedback(result);
                }),
              ),
            ),
          );
        }}
        size="compact"
        variant="ghost"
      >
        Copy
      </Button>
      {feedback === "" ? undefined : (
        <Text color="$mutedForeground" fontSize="$meta" role="status">
          {feedback}
        </Text>
      )}
    </View>
  );
}
