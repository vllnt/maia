import { useEffect, useState } from "react";

import type {
  CockpitClient,
  PortfolioIndex,
} from "@maiaos/client-core/cockpit";
import { Text, View } from "@tamagui/core";

import { Button, ScrollSurface } from "../../../ui/atoms";
import { OverlayFrame } from "../overlays";

import { type CreationFields, CreationForm } from "./form";
import { type CreationPhase, unfinished } from "./phase";
import { OutcomeList, PreviewList } from "./results";
import { useCreation } from "./use-creation";

type Creation = ReturnType<typeof useCreation>;

function PhaseActions({
  canPreview,
  creation,
  onClose,
}: {
  readonly canPreview: boolean;
  readonly creation: Creation;
  readonly onClose: () => void;
}) {
  const { confirm, phase, preview, reset, retry } = creation;
  if (phase.kind === "preview")
    return (
      <View flexDirection="row" gap="$space2" justifyContent="flex-end">
        <Button onPress={reset} variant="ghost">
          Edit
        </Button>
        <Button
          onPress={() => {
            confirm(phase.preview);
          }}
          variant="primary"
        >
          {`Create ${String(phase.preview.items.length)} Sessions`}
        </Button>
      </View>
    );
  if (phase.kind === "done")
    return (
      <View flexDirection="row" gap="$space2" justifyContent="flex-end">
        {unfinished(phase.outcomes) ? (
          <Button
            onPress={() => {
              retry(phase.preview, phase.outcomes);
            }}
          >
            Retry the unfinished items
          </Button>
        ) : undefined}
        <Button onPress={onClose} variant="primary">
          Done
        </Button>
      </View>
    );
  return (
    <View flexDirection="row" gap="$space2" justifyContent="flex-end">
      <Button onPress={onClose} variant="ghost">
        Cancel
      </Button>
      <Button
        disabled={
          !canPreview || (phase.kind !== "draft" && phase.kind !== "failed")
        }
        onPress={preview}
        variant="primary"
      >
        Preview
      </Button>
    </View>
  );
}

function PhaseBody({
  index,
  phase,
}: {
  readonly index: PortfolioIndex;
  readonly phase: CreationPhase;
}) {
  if (phase.kind === "preview")
    return <PreviewList index={index} preview={phase.preview} />;
  if (phase.kind === "running" || phase.kind === "done")
    return <OutcomeList outcomes={phase.outcomes} preview={phase.preview} />;
  if (phase.kind === "failed")
    return (
      <Text color="$errorForeground" fontSize="$caption" role="alert">
        {phase.message}
      </Text>
    );
  return null;
}

/**
 * One sheet for one Session and for a batch: pick the target, write one
 * task or one task per line, preview the exact list and confirm it once.
 */
export function CreateSheet({
  client,
  index,
  initialProjectId,
  initialText = "",
  mode,
  onBusy,
  onClose,
}: {
  readonly client: CockpitClient;
  readonly index: PortfolioIndex;
  readonly initialProjectId?: string;
  /** A task typed in the command dock, as the first message. */
  readonly initialText?: string;
  readonly mode: "bulk" | "single";
  /** A running batch keeps the sheet open until every item settles. */
  readonly onBusy: (busy: boolean) => void;
  readonly onClose: () => void;
}) {
  const [fields, setFields] = useState<CreationFields>({
    executor: "codex-cli",
    ...(initialProjectId === undefined ? {} : { projectId: initialProjectId }),
    text: initialText,
  });
  const creation = useCreation(client, { ...fields, mode });
  const editing =
    creation.phase.kind === "draft" || creation.phase.kind === "failed";
  const title =
    mode === "bulk" ? "Create Sessions from task lines" : "New Session";
  const canPreview =
    fields.projectId !== undefined &&
    (mode === "single" || fields.text.trim() !== "");
  const busy = creation.phase.kind === "running";
  useEffect(() => {
    onBusy(busy);
  }, [busy, onBusy]);
  const close = () => {
    if (!busy) onClose();
  };
  return (
    <OverlayFrame label={title} onClose={close} width={640}>
      <Text color="$foreground" fontSize="$body" fontWeight="600">
        {title}
      </Text>
      <ScrollSurface accessibilityLabel="Session settings">
        <View gap="$space3">
          {editing ? (
            <CreationForm
              choices={creation.choices}
              fields={fields}
              index={index}
              mode={mode}
              onChange={setFields}
            />
          ) : undefined}
          <PhaseBody index={index} phase={creation.phase} />
        </View>
      </ScrollSurface>
      <PhaseActions
        canPreview={canPreview}
        creation={creation}
        onClose={close}
      />
    </OverlayFrame>
  );
}
