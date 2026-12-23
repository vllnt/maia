"use client";

import { type KeyboardEvent, type RefObject, useRef, useState } from "react";

import {
  type ChipJump,
  ChipRow,
  ConnectionBanner,
  DiskPressure,
  StateChips,
  stateChipsOf,
  UsageLimitBanner,
} from "../../chips";
import { CommandConfirm, resolveCommand } from "../../commands";
import { Composer, TargetChip } from "../../composer";
import { ControlBar } from "../../control";
import type { ConversationSubject } from "../../lookup";
import {
  fieldStepOf,
  isComposingKey,
  phaseOf,
  type PickerColumn,
  pickerColumnOf,
  pickerSections,
  SessionPicker,
  StartProblem,
  startProblemOf,
} from "../../picker";
import { openFocusOf } from "../focus";
import {
  busyOf,
  composerListOf,
  type ConversationViewProps,
  holdsFor,
  reachOf,
  usageLimited,
  useSends,
  waitHintOf,
} from "../model";

/**
 * Open from the composer on supported Alt chords. Option text and IME stay in the field.
 */
const stepFieldOn =
  (
    { choice, onChoose, pickerOptions, subject }: ConversationViewProps,
    onOpen: (column: PickerColumn, opener: HTMLElement) => void,
  ) =>
  (event: KeyboardEvent<HTMLElement>) => {
    if (pickerOptions === undefined) return;
    const press = {
      altGraph: event.getModifierState("AltGraph"),
      altKey: event.altKey,
      code: event.code,
      composing: isComposingKey(event.nativeEvent),
      ctrlKey: event.ctrlKey,
      mac: /Mac|iPhone|iPad|iPod/u.test(navigator.platform),
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
    };
    const column = pickerColumnOf(press);
    if (column !== undefined) {
      event.preventDefault();
      onOpen(column, event.currentTarget);
      return;
    }
    const change = fieldStepOf(
      press,
      pickerSections({
        changeable: subject.picker.changeable,
        choice,
        options: pickerOptions,
        phase: phaseOf(subject.kind),
      }),
    );
    if (change === undefined) return;
    event.preventDefault();
    onChoose(change);
  };

const stoppedControl = ({ control }: ConversationViewProps) =>
  control?.label === "Stopped" ? control : undefined;

type FootProps = ConversationViewProps & {
  readonly onJump: (jump: ChipJump) => void;
  readonly onLeave: () => void;
};

/** The row of chips over the composer: the page's own first, then the conversation's state. */
const FootChips = ({
  chips,
  nodeKey,
  onJump,
  onUsageLimit,
  queued,
  subject,
}: Pick<
  FootProps,
  "chips" | "nodeKey" | "onJump" | "onUsageLimit" | "queued" | "subject"
>) => (
  <ChipRow
    notice={
      <>
        <ConnectionBanner />
        {nodeKey === undefined ? null : <DiskPressure nodeKey={nodeKey} />}
        {subject.usageLimit === undefined ? (
          subject.turn.kind === "paused" ? (
            <UsageLimitBanner />
          ) : null
        ) : (
          <UsageLimitBanner
            key={subject.usageLimit.turnId}
            limit={subject.usageLimit}
            {...(onUsageLimit === undefined ? {} : { onAction: onUsageLimit })}
          />
        )}
      </>
    }
  >
    {chips}
    <StateChips
      chips={stateChipsOf((queued ?? subject.queue).length)}
      onJump={onJump}
    />
  </ChipRow>
);

/** Why a new Session cannot start on the picker's choice; none for a started Session or no offer. */
const startProblemFor = ({
  choice,
  pickerOptions,
  subject,
}: ConversationViewProps) =>
  phaseOf(subject.kind) === "new" && pickerOptions !== undefined
    ? startProblemOf(choice, pickerOptions)
    : undefined;

/** The chip beside Send and the picker it opens, at the column `at` names. */
const FootPicker = ({
  at,
  choice,
  onAt,
  onChoose,
  onSwitch,
  opener,
  pickerOptions,
  subject,
}: ConversationViewProps & {
  readonly at?: PickerColumn;
  readonly onAt: (column?: PickerColumn) => void;
  readonly opener: RefObject<HTMLElement | null>;
}) => (
  <SessionPicker
    {...(at === undefined ? {} : { at })}
    changeable={subject.picker.changeable}
    choice={choice}
    onAt={onAt}
    onChange={onChoose}
    {...(onSwitch === undefined ? {} : { onSwitch })}
    opener={opener}
    options={pickerOptions}
    phase={phaseOf(subject.kind)}
  />
);

/** Closes an open picker when the Session or settings shown in it change. */
const usePickerOpening = (subject: ConversationSubject) => {
  const pickerTarget =
    phaseOf(subject.kind) === "started"
      ? JSON.stringify([
          subject.key,
          subject.picker.connectionId,
          subject.picker.executor,
          subject.picker.model,
          subject.picker.effort,
        ])
      : subject.key;
  const [opening, setOpening] = useState<{
    readonly column: PickerColumn;
    readonly target: string;
  }>();
  const current = opening?.target === pickerTarget ? opening : undefined;
  if (opening !== undefined && current === undefined) setOpening(undefined);
  const opener = useRef<HTMLElement>(null);
  const pickerAt = current?.column;
  const setPickerAt = (column?: PickerColumn, from?: HTMLElement) => {
    if (column !== undefined) opener.current = from ?? null;
    setOpening(
      column === undefined ? undefined : { column, target: pickerTarget },
    );
  };
  return { opener, pickerAt, setPickerAt };
};

const FootComposer = ({ onLeave, ...props }: Omit<FootProps, "onJump">) => {
  const { attach, draft, harness, mentions } = props;
  const { onDraftChange, onStop } = props;
  const { onTargetChange, onToggleMode, queueActions } = props;
  const { queued, refusal, savingSettings, sendMode, subject, targets } = props;
  const reach = reachOf(props);
  const { feedback, inBackground, send } = useSends(props, reach);
  const line = draft.trim();
  const list = composerListOf(harness);
  const outcome = resolveCommand(line, reach, list);
  const holds = holdsFor(harness, outcome, line);
  const waitHint = waitHintOf(harness, outcome, line) ?? feedback?.hint;
  const { opener, pickerAt, setPickerAt } = usePickerOpening(subject);
  const stopped = stoppedControl(props);
  const busy = busyOf(props);
  return (
    <Composer
      {...(attach === undefined ? {} : { attach })}
      {...(busy === undefined ? {} : { busy })}
      declining={feedback !== undefined}
      draft={draft}
      focusOnMount={openFocusOf(subject.kind) === "composer"}
      {...(list === undefined ? {} : { harness: list })}
      mentions={mentions}
      onChord={stepFieldOn(props, setPickerAt)}
      onDraftChange={onDraftChange}
      onLeave={onLeave}
      onSend={send}
      {...(inBackground === undefined
        ? {}
        : { onSendInBackground: inBackground })}
      {...(stopped === undefined ? {} : { onResume: stopped.onResume })}
      onStop={onStop}
      picker={
        <FootPicker
          {...props}
          {...(pickerAt === undefined ? {} : { at: pickerAt })}
          onAt={setPickerAt}
          opener={opener}
        />
      }
      {...(queueActions === undefined ? {} : { queueActions })}
      {...(onToggleMode === undefined ? {} : { onToggleMode })}
      queued={queued ?? subject.queue}
      reach={reach}
      {...(refusal === undefined ? {} : { refusal })}
      sendBlocked={savingSettings === true || holds}
      {...(sendMode === undefined ? {} : { sendMode })}
      target={
        subject.target === undefined || subject.kind !== "new" ? undefined : (
          <TargetChip
            label={subject.target}
            onChange={onTargetChange}
            options={targets}
            selected={subject.targetId}
          />
        )
      }
      turn={subject.turn}
      usageLimited={usageLimited(props)}
      {...(waitHint === undefined ? {} : { waitHint })}
    />
  );
};

export const Foot = ({ onJump, ...props }: FootProps) => {
  const { control, harness } = props;
  const problem = startProblemFor(props);
  return (
    <footer className="mx-auto w-full max-w-[56rem] shrink-0 px-[var(--shell-composer-inset-x)] pb-[max(var(--shell-chat-foot-pad-b),env(safe-area-inset-bottom))]">
      <FootChips {...props} onJump={onJump} />
      {control === undefined ? null : <ControlBar {...control} />}
      {harness === undefined ? null : <CommandConfirm {...harness} />}
      <FootComposer {...props} />
      {problem === undefined ? null : (
        <div className="mt-[var(--shell-composer-gap)]">
          <StartProblem problem={problem} />
        </div>
      )}
    </footer>
  );
};
