import { useState } from "react";

import type { InteractionTarget } from "@maiaos/client-core/interaction";
import type {
  InteractionOwner,
  InteractionView,
  InteractionViewState,
} from "@maiaos/client-core/interaction-view";
import { Text, View } from "@tamagui/core";

import { Button } from "../../ui/atoms/button";

import { InteractionCard } from "./interaction-card";
import { InteractionDialog } from "./interaction-dialog";
import {
  draftFor,
  type InteractionDrafts,
  updateDraft,
} from "./interaction-drafts";
import { useInteractionView } from "./use-interaction";

type RecordsProps = {
  readonly drafts: InteractionDrafts;
  readonly onDrafts: (drafts: InteractionDrafts) => void;
  readonly state?: InteractionViewState;
  readonly target: InteractionTarget;
  readonly view?: InteractionView;
};

function Recovery({
  state,
  view,
}: {
  readonly state: InteractionViewState;
  readonly view?: InteractionView;
}) {
  return (
    <View gap="$space2">
      {state.recovery.map((entry) => (
        <View gap="$space2" key={entry.interactionId}>
          <Text userSelect="text">{`Unverified submission: ${entry.interactionId} · ${entry.commandId}`}</Text>
          <Text>
            Retry sends the original answer with the same command ID. It does
            not send a new answer.
          </Text>
          <Button
            disabled={view === undefined || state.busy}
            onPress={() => view?.run(view.retry(entry.interactionId))}
          >
            Retry original answer
          </Button>
        </View>
      ))}
    </View>
  );
}

function Cards({ drafts, onDrafts, state, view }: RecordsProps) {
  return (
    <View gap="$space2">
      {state?.error === "denied"
        ? undefined
        : state?.page?.items.map((row) => {
            const item =
              state.detail?.interactionId === row.interactionId
                ? state.detail
                : row;
            const answer = draftFor(drafts, item);
            return (
              <InteractionCard
                answer={answer}
                answerDisabled={
                  state.error !== undefined ||
                  state.recovery.some(
                    (entry) => entry.interactionId === item.interactionId,
                  )
                }
                disabled={view === undefined || state.busy}
                item={item}
                key={item.interactionId}
                onChange={(value) => {
                  onDrafts(updateDraft(drafts, item.interactionId, value));
                }}
                onRead={() => view?.run(view.show(item.interactionId))}
                onSubmit={() => {
                  view?.run(view.submit(item.interactionId, answer));
                }}
              />
            );
          })}
    </View>
  );
}

function QuestionActions({ drafts, onDrafts, state, view }: RecordsProps) {
  return (
    <View gap="$space2">
      <Button
        disabled={view === undefined || state?.busy === true}
        onPress={() => view?.run(view.refresh())}
        variant="ghost"
      >
        Refresh questions
      </Button>
      {state?.page?.nextCursor === undefined ? undefined : (
        <Button
          disabled={view === undefined || state.busy}
          onPress={() => view?.run(view.refresh(state.page?.nextCursor))}
        >
          Next question page
        </Button>
      )}
      {drafts.size === 0 ? undefined : (
        <>
          <Text color="$mutedForeground" fontSize="$caption">
            Up to eight local drafts are kept for this Session view. Drafts are
            not answers.
          </Text>
          <Button
            onPress={() => {
              onDrafts(new Map());
            }}
            variant="ghost"
          >
            Clear local drafts
          </Button>
        </>
      )}
    </View>
  );
}

function QuestionRecords(props: RecordsProps) {
  const { state, target, view } = props;
  const scopeLabel = `Project ${target.projectId} · Session ${target.sessionId}`;
  const error =
    state?.error === undefined
      ? undefined
      : `Interaction ${state.error.replaceAll("_", " ")}. Refresh to read Node state; unverified submissions keep their original recovery key.`;
  return (
    <View gap="$space3" padding="$space4">
      <Text color="$mutedForeground" fontSize="$caption" userSelect="text">
        {scopeLabel}
      </Text>
      {state === undefined || state.busy ? (
        <Text role="status">Loading questions…</Text>
      ) : undefined}
      {error === undefined ? undefined : (
        <Text color="$errorForeground" role="status" userSelect="text">
          {error}
        </Text>
      )}
      {state?.page?.items.length === 0 ? (
        <Text>No questions on this page.</Text>
      ) : undefined}
      <Cards {...props} />
      {state === undefined ? undefined : <Recovery state={state} view={view} />}
      <QuestionActions {...props} />
    </View>
  );
}

export function InteractionPanel({
  owner,
  target,
}: {
  readonly owner?: InteractionOwner;
  readonly target: InteractionTarget;
}) {
  const [visible, setVisible] = useState(false);
  const { state, view } = useInteractionView(owner, target, visible);
  // State stays outside modal children; closing preserves drafts and recovery.
  const [drafts, setDrafts] = useState<InteractionDrafts>(new Map());
  return (
    <>
      <View gap="$space2" padding="$space2">
        <Button
          onPress={() => {
            setVisible(true);
          }}
          variant="ghost"
        >
          Recorded questions
        </Button>
        {!visible &&
          state?.recovery.map((entry) => (
            <Text key={entry.commandId} role="status" userSelect="text">
              {`Unverified submission: ${entry.interactionId} · ${entry.commandId}. Open questions to review.`}
            </Text>
          ))}
      </View>
      <InteractionDialog
        onClose={() => {
          setVisible(false);
        }}
        visible={visible}
      >
        <QuestionRecords
          drafts={drafts}
          onDrafts={setDrafts}
          state={state}
          target={target}
          view={view}
        />
      </InteractionDialog>
    </>
  );
}
