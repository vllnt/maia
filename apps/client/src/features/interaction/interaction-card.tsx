import type {
  InteractionAnswer,
  InteractionDetail,
} from "@maiaos/client-core/interaction";
import { getVariable, Text, useTheme, View } from "@tamagui/core";

import { Button } from "../../ui/atoms/button";
import { TextField } from "../../ui/atoms/text-field";
import { type as typeTokens } from "../../ui/tamagui.config";

import { hasDraft, toggleOption } from "./interaction-drafts";

type Props = {
  readonly answer: InteractionAnswer;
  readonly answerDisabled: boolean;
  readonly disabled: boolean;
  readonly item: InteractionDetail;
  readonly onChange: (answer: InteractionAnswer) => void;
  readonly onRead: () => void;
  readonly onSubmit: () => void;
};
function AnswerControls({ answer, disabled, item, onChange, onSubmit }: Props) {
  const theme = useTheme();
  // The native TextInput boundary exposes typography through its style prop.
  const inputStyle = {
    color: getVariable(theme.foreground),
    fontSize: typeTokens.body,
  };
  return (
    <View gap="$space2">
      {item.kind === "question" && answer.kind === "text" ? (
        <TextField
          accessibilityLabel={`Answer: ${item.subject}`}
          backgroundColor="$background"
          borderColor="$border"
          borderRadius="$md"
          borderWidth={1}
          editable={!disabled}
          focusStyle={{ borderColor: "$focusRing" }}
          maxLength={16_384}
          multiline
          onChangeText={(value) => {
            onChange({ kind: "text", value });
          }}
          padding="$space2"
          style={inputStyle}
          value={answer.value}
        />
      ) : undefined}
      {item.kind === "selection" && answer.kind === "selection"
        ? item.options.map((option) => (
            <Button
              accessibilityLabel={`${answer.optionIds.includes(option.optionId) ? "Selected" : "Select"}: ${option.label}`}
              disabled={disabled}
              key={option.optionId}
              onPress={() => {
                onChange(toggleOption(answer, option.optionId));
              }}
              variant={
                answer.optionIds.includes(option.optionId)
                  ? "secondary"
                  : "ghost"
              }
            >
              {option.label}
            </Button>
          ))
        : undefined}
      <Button
        disabled={disabled || !hasDraft(answer)}
        onPress={onSubmit}
        variant="primary"
      >
        Record answer
      </Button>
    </View>
  );
}
const recordedAnswer = (item: InteractionDetail) => {
  const answer = item.answer;
  if (answer === undefined) return;
  if (answer.kind === "text") return answer.value;
  return item.kind === "selection"
    ? item.options
        .filter((option) => answer.optionIds.includes(option.optionId))
        .map((option) => option.label)
        .join(", ")
    : undefined;
};
export function InteractionCard(props: Props) {
  const { answerDisabled, disabled, item, onRead } = props;
  return (
    <View
      borderTopColor="$border"
      borderTopWidth={1}
      gap="$space3"
      paddingVertical="$space4"
    >
      <Text color="$foreground" fontWeight="600" userSelect="text">
        {item.subject}
      </Text>
      <Text color="$foreground" userSelect="text">
        {item.body}
      </Text>
      <Text color="$mutedForeground" fontSize="$caption" userSelect="text">
        {`Last Node state: ${item.lifecycleStatus} · revision ${item.revision}`}
      </Text>
      <Text color="$mutedForeground" fontSize="$bodySmall">
        Recorded only. This answer does not authorize any operation.
      </Text>
      {item.lifecycleStatus === "pending" ? (
        <AnswerControls {...props} disabled={disabled || answerDisabled} />
      ) : undefined}
      {recordedAnswer(item) === undefined ? undefined : (
        <Text color="$foreground" userSelect="text">
          {`Recorded answer: ${recordedAnswer(item)}`}
        </Text>
      )}
      <Button disabled={disabled} onPress={onRead} variant="ghost">
        Read current record
      </Button>
    </View>
  );
}
