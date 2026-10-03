import type {
  InteractionAnswer,
  InteractionDetail,
} from "@maiaos/client-core/interaction";
import { getVariable, Text, useTheme, View } from "@tamagui/core";

import { Button, TextField } from "../../ui/atoms";
import { space, type as typeTokens } from "../../ui/theme";

import { hasDraft, toggleOption } from "./drafts";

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
          borderRadius="$control"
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
      {/* A selection takes one to eight options, so each is a toggle. */}
      {item.kind === "selection" && answer.kind === "selection"
        ? item.options.map((option) => (
            <Button
              accessibilityLabel={`${answer.optionIds.includes(option.optionId) ? "Selected" : "Select"}: ${option.label}`}
              disabled={disabled}
              key={option.optionId}
              onPress={() => {
                onChange(toggleOption(answer, option.optionId));
              }}
              pressed={answer.optionIds.includes(option.optionId)}
              variant="secondary"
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
        Answer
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
      {item.lifecycleStatus === "pending" ? undefined : (
        <Text color="$mutedForeground" fontSize="$meta" userSelect="text">
          {`${item.lifecycleStatus.charAt(0).toUpperCase()}${item.lifecycleStatus.slice(1)}`}
        </Text>
      )}
      {item.lifecycleStatus === "pending" ? (
        <AnswerControls {...props} disabled={disabled || answerDisabled} />
      ) : undefined}
      {recordedAnswer(item) === undefined ? undefined : (
        <Text color="$foreground" userSelect="text">
          {`Your answer: ${recordedAnswer(item)}`}
        </Text>
      )}
      {/* The quiet button's padding sits outside the text edge. */}
      <View alignItems="flex-start" marginLeft={-space.space3}>
        <Button
          disabled={disabled}
          onPress={onRead}
          size="compact"
          variant="ghost"
        >
          Reload
        </Button>
      </View>
    </View>
  );
}
