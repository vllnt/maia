import type {
  CreationOutcome,
  CreationPreview,
} from "@maiaos/client-core/cockpit";
import { Text, View } from "@tamagui/core";

import { Badge, semanticLabelProps } from "../../../ui/atoms";

import { outcomeDetail, stageTone, taskOf } from "./phase";

/** The exact list a person confirms, with what the client left out. */
export function PreviewList({
  preview,
}: {
  readonly preview: CreationPreview;
}) {
  return (
    <View gap="$space1">
      <Text
        color="$foreground"
        fontSize="$bodySmall"
        fontWeight="600"
        role="status"
      >
        {`${String(preview.items.length)} Sessions will be created (preview ${preview.digest})`}
      </Text>
      {preview.warnings.map((warning) => (
        <Text
          color="$statusWarningForeground"
          fontSize="$caption"
          key={warning}
        >
          {warning}
        </Text>
      ))}
      {preview.refusals.map((refusal) => (
        <Text color="$errorForeground" fontSize="$caption" key={refusal.line}>
          {`Line ${String(refusal.line)} left out: ${refusal.reason === "too_long" ? "longer than 16 KiB" : "beyond the batch limit"}`}
        </Text>
      ))}
      {preview.items.map((item) => (
        <Text
          color="$foreground"
          fontSize="$caption"
          key={item.index}
          numberOfLines={2}
        >
          {`${String(item.index + 1)}. ${taskOf(preview, item.index)}`}
        </Text>
      ))}
    </View>
  );
}

/** One row per previewed item: its stage, receipts or the Node's refusal. */
export function OutcomeList({
  outcomes,
  preview,
}: {
  readonly outcomes: readonly CreationOutcome[];
  readonly preview: CreationPreview;
}) {
  return (
    <View gap="$space1" role="list" {...semanticLabelProps("Creation results")}>
      {outcomes.map((outcome) => (
        <View
          alignItems="center"
          flexDirection="row"
          gap="$space2"
          key={outcome.index}
          role="listitem"
        >
          <Badge tone={stageTone(outcome.stage)}>{outcome.stage}</Badge>
          <Text
            color="$foreground"
            flex={1}
            fontSize="$caption"
            numberOfLines={1}
          >
            {`${String(outcome.index + 1)}. ${taskOf(preview, outcome.index)}`}
          </Text>
          <Text color="$mutedForeground" fontSize="$caption" numberOfLines={1}>
            {outcomeDetail(outcome)}
          </Text>
        </View>
      ))}
    </View>
  );
}
