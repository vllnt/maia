import {
  type CreationOutcome,
  creationOutcomeDetail,
  type CreationPreview,
  type PortfolioIndex,
} from "@maiaos/client-core/cockpit";
import { Text, View } from "@tamagui/core";

import { Badge, semanticLabelProps } from "../../../ui/atoms";

import { previewTarget, shownTask, stageTone, taskOf } from "./phase";

const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "medium" });

/** The exact list a person confirms, with what the client left out. */
export function PreviewList({
  index,
  preview,
}: {
  readonly index: PortfolioIndex;
  readonly preview: CreationPreview;
}) {
  const projectName =
    index.projects.get(preview.projectId)?.name ?? preview.projectId;
  return (
    <View gap="$space1">
      {previewTarget(preview, projectName, (at) => clock.format(at)).map(
        (line) => (
          <Text
            color="$foreground"
            fontSize="$caption"
            key={line}
            userSelect="text"
          >
            {line}
          </Text>
        ),
      )}
      <Text
        color="$foreground"
        fontSize="$bodySmall"
        fontWeight="600"
        role="status"
      >
        {`${String(preview.items.length)} ${preview.items.length === 1 ? "Session" : "Sessions"} to create`}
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
          userSelect="text"
        >
          {`${String(item.index + 1)}. ${shownTask(item.task)}`}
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
          alignItems="flex-start"
          flexDirection="row"
          gap="$space2"
          key={outcome.index}
          role="listitem"
        >
          <Badge tone={stageTone(outcome.stage)}>{outcome.stage}</Badge>
          <View flex={1} gap="$space1" minWidth={0}>
            <Text color="$foreground" fontSize="$caption" numberOfLines={1}>
              {`${String(outcome.index + 1)}. ${taskOf(preview, outcome.index)}`}
            </Text>
            {/* The full receipt or command ID wraps: a cut-off ID is no reference. */}
            <Text
              color="$mutedForeground"
              fontSize="$caption"
              userSelect="text"
            >
              {creationOutcomeDetail(outcome)}
            </Text>
          </View>
        </View>
      ))}
    </View>
  );
}
