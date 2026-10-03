import { useState } from "react";

import type { InteractionTarget } from "@maiaos/client-core/interaction";
import type {
  InteractionOwner,
  InteractionView,
  InteractionViewState,
} from "@maiaos/client-core/interaction-view";
import { Text, View } from "@tamagui/core";

import { Button, IconButton } from "../../ui/atoms";

import { InteractionCard } from "./card";
import { InteractionDialog } from "./dialog";
import { draftFor, type InteractionDrafts, updateDraft } from "./drafts";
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
          <Text>Not sure your answer was saved.</Text>
          <Button
            disabled={view === undefined || state.busy}
            onPress={() => view?.run(view.retry(entry.interactionId))}
          >
            Send again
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
    <View gap="$space2" paddingBottom="$space2">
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
          More
        </Button>
      )}
      {drafts.size === 0 ? undefined : (
        <Button
          onPress={() => {
            onDrafts(new Map());
          }}
          variant="ghost"
        >
          Clear drafts
        </Button>
      )}
    </View>
  );
}

function QuestionRecords(props: RecordsProps) {
  const { state, view } = props;
  const error =
    state?.error === undefined
      ? undefined
      : `Couldn’t load questions (${state.error.replaceAll("_", " ")}).`;
  return (
    <View gap="$space3" padding="$space4">
      {state === undefined || state.busy ? (
        <Text role="status">Loading questions…</Text>
      ) : undefined}
      {error === undefined ? undefined : (
        <Text color="$errorForeground" role="status" userSelect="text">
          {error}
        </Text>
      )}
      {state?.page?.items.length === 0 ? <Text>No questions.</Text> : undefined}
      {(state?.page?.items.length ?? 0) > 0 ? (
        <Text color="$mutedForeground" fontSize="$meta">
          Answers don’t approve actions.
        </Text>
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
      <IconButton
        glyph={
          (state?.recovery.length ?? 0) > 0
            ? "triangleAlert"
            : "messageCircleQuestion"
        }
        label="Questions"
        onPress={() => {
          setVisible(true);
        }}
        variant="surface"
      />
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
