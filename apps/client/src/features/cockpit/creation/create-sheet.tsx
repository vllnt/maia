import { useEffect, useState } from "react";

import {
  type CockpitClient,
  DEFAULT_EXECUTOR,
  type PortfolioIndex,
} from "@maiaos/client-core/cockpit";
import type { NodeEntry } from "@maiaos/client-core/node-registry";
import { Text, View } from "@tamagui/core";

import { Button, ScrollSurface, semanticLabelProps } from "../../../ui/atoms";
import { OverlayFrame } from "../overlays";

import { type CreationFields, CreationForm } from "./form";
import { type CreationPhase, unfinished } from "./phase";
import { previewHint } from "./preview-hint";
import { OutcomeList, PreviewList } from "./results";
import { useCreation } from "./use-creation";

type Creation = ReturnType<typeof useCreation>;

function PhaseActions({
  available,
  canPreview,
  creation,
  hint,
  onClose,
}: {
  readonly available: boolean;
  readonly canPreview: boolean;
  readonly creation: Creation;
  /** What the draft still needs before Preview. */
  readonly hint?: string;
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
          disabled={!available}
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
            disabled={!available}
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
  const enabled =
    canPreview && (phase.kind === "draft" || phase.kind === "failed");
  return (
    <DraftActions
      enabled={enabled}
      {...(hint === undefined ? {} : { hint })}
      onClose={onClose}
      onPreview={preview}
    />
  );
}

/** Cancel and Preview, with what the draft still needs before Preview. */
function DraftActions({
  enabled,
  hint,
  onClose,
  onPreview,
}: {
  readonly enabled: boolean;
  readonly hint?: string;
  readonly onClose: () => void;
  readonly onPreview: () => void;
}) {
  return (
    <View gap="$space2">
      {hint === undefined ? undefined : (
        <Text
          aria-live="polite"
          color="$mutedForeground"
          fontSize="$meta"
          role="status"
          textAlign="right"
        >
          {hint}
        </Text>
      )}
      <View flexDirection="row" gap="$space2" justifyContent="flex-end">
        <Button onPress={onClose} variant="ghost">
          Cancel
        </Button>
        <Button disabled={!enabled} onPress={onPreview} variant="primary">
          Preview
        </Button>
      </View>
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

/** A Node New Session can start on: its client and its Projects. */
export type CreationTarget = {
  readonly client: CockpitClient;
  readonly index: PortfolioIndex;
  readonly node: NodeEntry;
};

/** Picking another Node starts the draft over with that Node's choices. */
function NodePicker({
  nodeId,
  onPick,
  targets,
}: {
  readonly nodeId: string;
  readonly onPick: (nodeId: string) => void;
  readonly targets: readonly CreationTarget[];
}) {
  return (
    <View gap="$space1">
      <Text color="$mutedForeground" fontSize="$caption" fontWeight="600">
        Node
      </Text>
      <View
        flexDirection="row"
        flexWrap="wrap"
        gap="$space1"
        role="group"
        {...semanticLabelProps("Node")}
      >
        {targets.map(({ node }) => (
          <Button
            key={node.nodeId}
            onPress={() => {
              onPick(node.nodeId);
            }}
            pressed={node.nodeId === nodeId}
            size="compact"
            variant={node.nodeId === nodeId ? "primary" : "secondary"}
          >
            {node.hostLabel}
          </Button>
        ))}
      </View>
    </View>
  );
}

/** Keep the selected client when its registration disappears; never retarget a preview. */
function useCreationTarget(
  targets: readonly [CreationTarget, ...CreationTarget[]],
  initialNodeId?: string,
) {
  const [selected, setSelected] = useState(
    targets.find(({ node }) => node.nodeId === initialNodeId) ?? targets[0],
  );
  const target = targets.find(
    ({ client, node }) =>
      client === selected.client && node.nodeId === selected.node.nodeId,
  );
  const pick = (nodeId: string) => {
    const next = targets.find(({ node }) => node.nodeId === nodeId);
    if (next !== undefined) setSelected(next);
  };
  return [target ?? selected, pick, target !== undefined] as const;
}

/**
 * The editable draft: the Node when there is a choice, then the form. A new
 * Node clears the Project and account picked on the previous one.
 */
function Draft({
  choices,
  fields,
  index,
  mode,
  nodeId,
  onChange,
  onPickNode,
  targets,
}: Parameters<typeof CreationForm>[0] & {
  readonly nodeId: string;
  readonly onPickNode: (nodeId: string) => void;
  readonly targets: readonly CreationTarget[];
}) {
  const { executor, text } = fields;
  return (
    <>
      <NodePicker
        nodeId={nodeId}
        onPick={(picked) => {
          onPickNode(picked);
          onChange({ executor, text });
        }}
        targets={targets}
      />
      <CreationForm
        choices={choices}
        fields={fields}
        index={index}
        mode={mode}
        onChange={onChange}
      />
    </>
  );
}

/**
 * One sheet for one Session and for a batch: pick the Node and the target,
 * write one task or one task per line, preview the exact list and confirm
 * it once. The Node answers every read and the creation itself.
 */
function NodeAvailability({ available }: { readonly available: boolean }) {
  return available ? null : (
    <Text color="$errorForeground" fontSize="$caption" role="alert">
      The selected Node is no longer available or its registration changed.
      Close this sheet and open a new draft to choose a Node.
    </Text>
  );
}

type CreateSheetProps = {
  readonly initialNodeId?: string;
  readonly initialProjectId?: string;
  /** A task typed in the command dock, as the first message. */
  readonly initialText?: string;
  readonly mode: "bulk" | "single";
  /** A running batch keeps the sheet open until every item settles. */
  readonly onBusy: (busy: boolean) => void;
  readonly onClose: () => void;
  /** The Nodes it can start on; at least one. */
  readonly targets: readonly [CreationTarget, ...CreationTarget[]];
};

/** A rule under the scrolling settings marks where they continue. */
export function CreateSheet({
  initialNodeId,
  initialProjectId,
  initialText = "",
  mode,
  onBusy,
  onClose,
  targets,
}: CreateSheetProps) {
  const [target, setNodeId, available] = useCreationTarget(
    targets,
    initialNodeId,
  );
  const { client, index, node } = target;
  const [fields, setFields] = useState<CreationFields>({
    executor: DEFAULT_EXECUTOR,
    ...(initialProjectId === undefined ? {} : { projectId: initialProjectId }),
    text: initialText,
  });
  const creation = useCreation(client, { ...fields, mode });
  const editing =
    creation.phase.kind === "draft" || creation.phase.kind === "failed";
  const title =
    mode === "bulk" ? "Create Sessions from task lines" : "New Session";
  const blocked = previewHint(available, mode, fields);
  const canPreview = available && blocked === undefined;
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
      <ScrollSurface
        accessibilityLabel="Session settings"
        borderBottomColor="$border"
        borderBottomWidth={1}
      >
        <View gap="$space3">
          <NodeAvailability available={available} />
          {editing ? (
            <Draft
              choices={creation.choices}
              fields={fields}
              index={index}
              mode={mode}
              nodeId={node.nodeId}
              onChange={setFields}
              onPickNode={setNodeId}
              targets={targets}
            />
          ) : undefined}
          <PhaseBody index={index} phase={creation.phase} />
        </View>
      </ScrollSurface>
      <PhaseActions
        available={available}
        canPreview={canPreview}
        creation={creation}
        {...(editing && blocked !== undefined ? { hint: blocked } : {})}
        onClose={close}
      />
    </OverlayFrame>
  );
}
