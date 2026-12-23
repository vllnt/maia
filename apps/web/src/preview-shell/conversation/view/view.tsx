"use client";

import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";

import { parseSessionCommandLine } from "@maiaos/protocol";
import { Server } from "lucide-react";

import type {
  ForkPoint,
  PickerOptions,
  SettingsChange,
  SwitchTarget,
} from "../..";
import {
  type HarnessCommands,
  type HarnessEntry,
  type HarnessTools,
  isRunBusy,
} from "../../chat-tools";
import { ExecutorIcon } from "../../executor-icon";
import type { HistoryFindReader, ReadAttachedFile } from "../../frame";
import type { Principal } from "../../people";
import { HereNowStrip } from "../../presence";
import { SecretAsks } from "../../secrets";
import { type Answer, AnswerDraftsProvider } from "../answer";
import type { ComposerAttach } from "../attachments";
import {
  type ChipJump,
  ChipRow,
  ConnectionBanner,
  DiskPressure,
  StateChips,
  stateChipsOf,
  type UsageLimitAction,
  UsageLimitBanner,
} from "../chips";
import {
  CommandConfirm,
  type CommandName,
  heldHintOf,
  type Outcome,
  type PanelTab,
  type Reach,
  resolveCommand,
} from "../commands";
import {
  Composer,
  type ComposerRefusal,
  TargetChip,
  type TargetOption,
  useFeedbackDecline,
} from "../composer";
import { ControlBar, type ControlBarProps } from "../control";
import { FindBar, FindButton, useFind } from "../find";
import { GoalBar, type SessionGoal } from "../goal-bar";
import type { ConversationSubject } from "../lookup";
import { Header } from "../lookup";
import { MachineChip } from "../machine";
import { focusMessageBar } from "../message";
import type { MentionSource } from "../multiplayer";
import type { SendMode } from "../outbox";
import { EmptyState } from "../outbox";
import {
  fieldStepOf,
  isComposingKey,
  metaOf,
  phaseOf,
  type PickerChange,
  type PickerChoice,
  type PickerColumn,
  pickerColumnOf,
  pickerSections,
  SessionPicker,
  StartProblem,
  startProblemOf,
  summaryOf,
} from "../picker";
import type { QueueActions, QueuedRow } from "../queue";
import { Transcript, TurnFooter } from "../transcript";

import { mayTakeFocus, openFocusOf } from "./focus";
import { ReadNotice } from "./read-notice";

export type ConversationViewProps = {
  /** The files the next message carries and the "+" that adds them; absent leaves the "+" off. */
  readonly attach?: ComposerAttach;
  /** The chips the page adds first to the row over the composer, such as a Session's goal; the conversation adds its own after them. */
  readonly chips?: ReactNode;
  /** What the picker has selected now; it starts from `subject.picker`. */
  readonly choice: PickerChoice;
  /** Lifecycle and goal controls for this Session. */
  readonly control?: ControlBarProps;
  /** The unsent text. The caller owns it, so it can outlive the view. */
  readonly draft: string;
  /** The file paths the Node listed for this conversation (a Session's changed files): the transcript links them. */
  readonly files?: readonly string[];
  /** The goal the Session works on, pinned over the transcript; absent shows no bar. */
  readonly goal?: SessionGoal;
  /** A Session's executor commands: the menu lists them, a line naming one runs through its preview and confirmation, and the header offers Compact. Absent for any other chat. */
  readonly harness?: HarnessTools;
  readonly headerEnd?: ReactNode;
  /** The Session's own header buttons before Archive: Snooze. */
  readonly headerSessionActions?: ReactNode;
  readonly headerStart?: ReactNode;
  readonly historyFind?: HistoryFindReader;
  /** Gives each child row and each waiting Session a real link, for an app that routes by URL. */
  readonly hrefOf?: (sessionId: string) => string;
  /** Holds a send while the Node saves the Session's next-turn settings. */
  readonly isSendHeld?: () => boolean;
  /** What mentions can name and who is who: the composer's `@`, `#` and `~` menu, the chips in the transcript and the authors' faces. Absent shows plain text. */
  readonly mentions?: MentionSource;
  readonly nodeKey?: string;
  /** Called with the answer to a question card; absent shows the question as text. */
  readonly onAnswer?: (answer: Answer) => void;
  /** Archives the Session the view shows, with Undo; absent leaves the header without Archive. */
  readonly onArchive?: () => void;
  readonly onArchiveSession?: (sessionId: string) => void;
  readonly onChoose: (change: PickerChange) => void;
  /** Runs `/new`, `/task`, `/goal`, `/agent` and `/routine`; absent leaves them out of the menu. */
  readonly onCommand?: (name: CommandName, arguments_: string) => void;
  /** The Node took an executor command sent from the draft: the draft empties while it still holds that line. */
  readonly onCommandSent?: (line: string) => void;
  readonly onDraftChange: (value: string) => void;
  /** Saves the edited goal; absent shows the goal as plain text. */
  readonly onEditGoal?: (text: string) => void;
  /** Starts a new Session at a message's turn: Fork, Retry or Edit from its actions; absent leaves them disabled with what they need. */
  readonly onFork?: (point: ForkPoint) => void;
  /** Opens a file the transcript links in the right panel; absent leaves paths as text. */
  readonly onOpenFile?: (path: string, line?: number) => void;
  /** Opens a right-panel tab for `/sessions` and `/settings`, and for `/agent` and `/routine` with no text; absent leaves them out. */
  readonly onOpenPanel?: (tab: PanelTab) => void;
  /** Opens an Agent's profile from its chat header. */
  readonly onOpenProfile?: () => void;
  readonly onOpenSession?: (sessionId: string) => void;
  /** Reads the transcript again after a read that failed; absent shows no Retry. */
  readonly onReload?: () => void;
  /** Renames the Session the view shows (the header's name); absent keeps the name plain. */
  readonly onRename?: (title: string, onFailed: () => void) => void;
  /** Sends a message the Node refused again, by its id; absent shows no Retry. */
  readonly onRetry?: (messageId: string) => void;
  /** Sends plain text to the conversation, queued or steering while a turn runs; a command goes to `onCommand` or `onOpenPanel` instead. */
  readonly onSend: (text: string, mode?: SendMode) => void;
  /** Starts a new Session with plain text in the background on Mod+Enter, keeping the draft page; absent makes Mod+Enter send. */
  readonly onSendInBackground?: (text: string) => void;
  /**
   * Sends a model or effort a started Session's picker changed in place
   * (`session.settings.set`, where `subject.picker.changeable` allows it);
   * `onSettled` releases the next choice after the write. Absent keeps the
   * change in the picker.
   */
  readonly onSettings?: (change: SettingsChange, onSettled: () => void) => void;
  readonly onStop?: () => void;
  readonly onStopSession?: (sessionId: string) => void;
  /** "New Session with…" in a started Session's picker: the Node carries this conversation to that executor or model (`session.switch`); absent hides the action. */
  readonly onSwitch?: (target: SwitchTarget) => void;
  /** Switches the Project a new chat goes to; needs `targets`. */
  readonly onTargetChange?: (projectId: string) => void;
  /** Switches what Enter does while a turn runs (queue or steer); absent shows no switch. */
  readonly onToggleMode?: () => void;
  readonly onUsageLimit?: UsageLimitAction;
  /** The executors, models and efforts the picker offers; absent shows the selection as text. */
  readonly pickerOptions?: PickerOptions;
  /** The people and Agents here now, for the strip in a Project chat or Session header; absent shows no strip. */
  readonly presence?: readonly Principal[];
  /** Send now, Edit and Remove on each queued message; absent shows the queue without them. */
  readonly queueActions?: QueueActions;
  /** The queue over the composer, with what a change left; absent shows `subject.queue` unchanged. */
  readonly queued?: readonly QueuedRow[];
  /** Reads a page or drawing a message carried, to show it under the message; absent shows its name alone. */
  readonly readFile?: ReadAttachedFile;
  /** The Node would refuse the Session a new chat's first message starts (no room): the composer says why and Send waits. */
  readonly refusal?: ComposerRefusal;
  readonly savingSettings?: boolean;
  /** A message with the draft's text is on its way, so Send waits. */
  readonly sending?: boolean;
  /** What Enter does with a message while a turn runs; queue when absent. */
  readonly sendMode?: SendMode;
  /** The shown Session's goal sheet is in reach, so `/goal` is Maia's and runs through `onCommand`; absent leaves `/goal` to the executor. */
  readonly sessionGoal?: boolean;
  readonly stopping?: boolean;
  readonly subject: ConversationSubject;
  /** The Projects a new chat could go to. */
  readonly targets?: readonly TargetOption[];
};

const COMMAND_HINT = "Type / for commands";

/** The names of the commands a Session runs (declared and not refused): a message that starts with one shows it as a chip. */
const runnableNamesOf = (
  list: HarnessCommands | undefined,
): ReadonlySet<string> | undefined =>
  list === undefined
    ? undefined
    : new Set(
        list.entries
          .filter((entry) => entry.class !== "refused")
          .map(({ name }) => name),
      );

const CHECKING_WORDS = "Checking this Session's commands…";
const UNCHECKED_WORDS = "Couldn't check this Session's commands. Trying again…";
const ELSEWHERE_WORDS =
  "A command on another Session is on its way. Run this one once it answers.";
const SETTLE_WORDS =
  "The last command may have run: Try again or Dismiss it first.";

/** Why the executor's commands wait right now: another Session's command is on its way, or this Session's may have run. */
const waitOf = (harness: HarnessTools): string | undefined => {
  if (harness.busyElsewhere === true) return ELSEWHERE_WORDS;
  return harness.run.status === "unanswered" ? SETTLE_WORDS : undefined;
};

/**
 * The list the composer runs from: the Session's, where each runnable
 * command holds with why while the commands wait (`waitOf`), so a typed
 * line and a menu row hold the same way, with the same words.
 */
const composerListOf = (
  harness: HarnessTools | undefined,
): HarnessCommands | undefined => {
  const list = harness?.list;
  const why = harness === undefined ? undefined : waitOf(harness);
  if (list === undefined || why === undefined) return list;
  return {
    ...list,
    entries: list.entries.map((entry): HarnessEntry =>
      entry.class === "refused"
        ? entry
        : { ...entry, class: "refused", summary: why },
    ),
  };
};

/**
 * Why Send waits on a line before the Session's list answered, in words:
 * it starts with a `/word` the list may declare, which never goes as text.
 * The page is checking, or could not check and reads again soon. None
 * while it may go, nor in a chat that reads no list, such as a Session's
 * without an executor.
 */
const waitHintOf = (
  harness: HarnessTools | undefined,
  outcome: Outcome,
  text: string,
): string | undefined => {
  if (
    harness === undefined ||
    harness.list !== undefined ||
    outcome.kind !== "text" ||
    parseSessionCommandLine(text) === undefined
  )
    return undefined;
  return harness.listFailed === true ? UNCHECKED_WORDS : CHECKING_WORDS;
};

/** Whether Send holds the line: this Session's command is on its way (its bar says so), or the line waits (`waitHintOf`). */
const holdsFor = (
  harness: HarnessTools | undefined,
  outcome: Outcome,
  text: string,
): boolean =>
  harness !== undefined &&
  (isRunBusy(harness.run) || waitHintOf(harness, outcome, text) !== undefined);

const reachOf = ({
  onCommand,
  onOpenPanel,
  sessionGoal,
}: Pick<
  ConversationViewProps,
  "onCommand" | "onOpenPanel" | "sessionGoal"
>): Reach => ({
  command: onCommand !== undefined,
  goal: sessionGoal === true,
  panel: onOpenPanel !== undefined,
});

const Top = ({
  choice,
  goal,
  harness,
  headerEnd,
  headerSessionActions,
  headerStart,
  onArchive,
  onEditGoal,
  onOpenProfile,
  onRename,
  pickerOptions,
  presence,
  subject,
}: ConversationViewProps) => {
  const summary = summaryOf(choice, pickerOptions);
  return (
    <>
      <Header
        agent={subject.kind === "agent" ? { onOpen: onOpenProfile } : undefined}
        end={headerEnd}
        machine={
          subject.machine === undefined ? undefined : (
            <MachineChip machine={subject.machine} />
          )
        }
        mark={subject.mark}
        meta={metaOf(summary, { machine: subject.machine === undefined })}
        metaMarks={
          <>
            {subject.machine === undefined ? (
              <Server
                aria-hidden="true"
                className="h-3.5 w-3.5 text-[oklch(var(--shell-text-secondary))]"
                strokeWidth={1.5}
              />
            ) : null}
            <ExecutorIcon decorative executorId={summary.executorId} />
          </>
        }
        name={subject.title}
        {...(onArchive === undefined ? {} : { onArchive })}
        {...(harness === undefined ||
        runnableNamesOf(harness.list)?.has("compact") !== true
          ? {}
          : {
              compactBusy:
                isRunBusy(harness.run) || waitOf(harness) !== undefined,
              onCompact: () => {
                harness.start({ name: "compact" });
              },
            })}
        {...(onRename === undefined ? {} : { onRename })}
        presence={
          presence === undefined ? undefined : (
            <HereNowStrip principals={presence} />
          )
        }
        scope={subject.scope}
        sessionActions={headerSessionActions}
        start={headerStart}
      />
      {goal === undefined ? null : <GoalBar goal={goal} onEdit={onEditGoal} />}
      <SecretAsks names={subject.secretNames} />
    </>
  );
};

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

/** Mod+Enter's start in the background: plain text alone, unless Send holds it; a command runs as Enter runs it. */
export const inBackgroundOf = (
  { harness, isSendHeld, onSendInBackground }: ConversationViewProps,
  reach: Reach,
  send: (text: string) => void,
) =>
  onSendInBackground === undefined
    ? undefined
    : (text: string) => {
        if (isSendHeld?.() === true) return;
        const outcome = resolveCommand(text, reach, composerListOf(harness));
        if (outcome.kind === "text" && !holdsFor(harness, outcome, text))
          onSendInBackground(text);
        else send(text);
      };

const stoppedControl = ({ control }: ConversationViewProps) =>
  control?.label === "Stopped" ? control : undefined;

const interrupting = ({ control, stopping }: ConversationViewProps) =>
  stopping === true || control?.stopping === true;

const usageLimited = ({ subject }: ConversationViewProps) =>
  subject.usageLimit !== undefined || subject.turn.kind === "paused";

/**
 * What Send does with a line: plain text goes to `onSend`; Maia's command
 * runs or opens its tab; an executor command goes to its preview, and the
 * draft stays until the Node took it, then settles as it read at Send (a
 * menu pick sends `/clear` from a draft of `/cl`); a line that holds
 * (`heldHintOf`, `holdsFor`) sends nothing.
 */
export const sendOf =
  (
    props: ConversationViewProps,
    reach: Reach,
    decline?: (text: string) => void,
  ) =>
  (text: string, mode?: SendMode) => {
    const {
      control,
      draft,
      harness,
      onCommandSent,
      onDraftChange,
      onOpenPanel,
      onSend,
      sending,
    } = props;
    if (
      props.isSendHeld?.() === true ||
      sending === true ||
      interrupting(props) ||
      control?.resuming === true ||
      usageLimited(props)
    )
      return;
    const outcome = resolveCommand(text, reach, composerListOf(harness));
    if (holdsFor(harness, outcome, text) || heldHintOf(outcome) !== undefined)
      return;
    const typed = draft.trim();
    if (outcome.kind === "text") (decline ?? onSend)(text, mode);
    else if (outcome.kind === "harness")
      harness?.start({
        name: outcome.entry.name,
        onDone: () => {
          onCommandSent?.(typed);
        },
        ...(outcome.args === undefined ? {} : { text: outcome.args }),
      });
    else {
      onDraftChange("");
      if (outcome.kind === "panel") onOpenPanel?.(outcome.tab);
      else if (outcome.kind === "command")
        props.onCommand?.(outcome.name, outcome.args);
    }
  };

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

/**
 * Send and Mod+Enter's start in the background, with the feedback that
 * declines an open approval in place of a message (`useFeedbackDecline`).
 */
const useSends = (props: ConversationViewProps, reach: Reach) => {
  const { draft, onDraftChange, subject } = props;
  const feedback = useFeedbackDecline(subject.turn, draft, onDraftChange);
  const send = sendOf(props, reach, feedback?.decline);
  return { feedback, inBackground: inBackgroundOf(props, reach, send), send };
};

const busyOf = (props: ConversationViewProps) => {
  if (interrupting(props)) return "stopping";
  if (props.control?.resuming === true) return "resuming";
  return props.sending === true ? "sending" : undefined;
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

const Foot = ({ onJump, ...props }: FootProps) => {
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

/**
 * Brings what a chip names into view and focus: the queued messages. The
 * focus lands on the box, which a ring shows, never on a control inside
 * it, so an Enter after a jump sends nothing by itself.
 */
const jumpIn = (section: RefObject<HTMLElement | null>) => {
  const target = section.current?.querySelector<HTMLElement>("[data-queued]");
  target?.scrollIntoView({ block: "nearest" });
  target?.focus({ preventScroll: true });
};

/** Moves the focus to the conversation itself, where the frame's single keys act. */
const focusConversation = (section: RefObject<HTMLElement | null>) => {
  section.current?.focus({ preventScroll: true });
};

/**
 * Focuses an opened conversation (not its composer, see `openFocusOf`)
 * once per conversation, unless the person works the rail or the panel.
 */
const useOpenFocus = (
  section: RefObject<HTMLElement | null>,
  subject: ConversationSubject,
) => {
  const { key, kind } = subject;
  useEffect(() => {
    const element = section.current;
    if (element === null || openFocusOf(kind) !== "conversation") return;
    if (mayTakeFocus(document.activeElement, element.closest("main")))
      element.focus({ preventScroll: true });
  }, [key, kind, section]);
  useEffect(() => {
    const node = section.current;
    if (node === null) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (
        event.target !== node ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        isComposingKey(event)
      )
        return;
      if (event.key === "ArrowUp") focusMessageBar(node, true);
      else if (event.key === "i" || event.key === "Enter")
        node
          .querySelector<HTMLTextAreaElement>("textarea:not([disabled])")
          ?.focus();
      else return;
      event.preventDefault();
    };
    node.addEventListener("keydown", onKey);
    return () => {
      node.removeEventListener("keydown", onKey);
    };
  }, [section]);
};

/**
 * The centre of a conversation whose transcript the Node has not given yet:
 * its title and what the page already knows of it (its latest answer), never
 * that it has no messages. The strip above says how the read goes.
 */
const NotYetRead = ({ subject }: { readonly subject: ConversationSubject }) => (
  <div className="flex flex-1 flex-col items-center justify-center gap-y-2 px-[var(--shell-chat-pad-x)] text-center">
    <h2 className="m-0 text-lg font-[var(--shell-fw-semibold)] leading-7 text-[oklch(var(--shell-text-primary))] md:text-2xl md:leading-8">
      {subject.emptyHeading}
    </h2>
    {subject.lastKnown === undefined ? null : (
      <p className="m-0 max-w-xl text-[length:var(--shell-fs-body)] text-[oklch(var(--shell-text-secondary))]">
        {subject.lastKnown}
      </p>
    )}
  </div>
);

const EmptyConversation = (props: ConversationViewProps) => {
  const { hrefOf, onAnswer, onDraftChange, onOpenSession, subject } = props;
  const reach = reachOf(props);
  return (
    <>
      {subject.read === undefined ? (
        <EmptyState
          heading={subject.emptyHeading}
          hint={reach.command || reach.panel ? COMMAND_HINT : undefined}
          hrefOf={hrefOf}
          line={subject.emptyLine}
          onOpenSession={onOpenSession}
          onSuggest={onDraftChange}
          suggestions={subject.suggestions}
          waiting={subject.waiting}
        />
      ) : (
        // A read that has not answered, failed or met a busy Node never says the conversation has no messages.
        <NotYetRead subject={subject} />
      )}
      {/* A question, a failure or a working turn needs the person even before the first message shows. */}
      <div className="mx-auto w-full max-w-[56rem] shrink-0 px-[var(--shell-chat-pad-x)] empty:hidden">
        <TurnFooter onAnswer={onAnswer} turn={subject.turn} />
      </div>
    </>
  );
};

/**
 * One conversation, whoever the person talks to: a Project's manager, a Session shown
 * full page, an Agent's chat or a new Session with no messages. The view
 * renders and nothing more. Each state, choice and send arrives as a prop or
 * leaves as a callback, so the Session launcher can render an empty `subject` too.
 */
export const ConversationView = (props: ConversationViewProps) => {
  const { harness, hrefOf, mentions, onAnswer, onArchiveSession } = props;
  const { files, onFork, onOpenFile, onReload, onRetry, readFile } = props;
  const { headerEnd, historyFind, onOpenSession, onStopSession, subject } =
    props;
  const find = useFind(historyFind, subject.messages);
  const section = useRef<HTMLElement>(null);
  useOpenFocus(section, subject);
  return (
    <section
      aria-label={subject.title}
      className="flex h-full min-h-0 min-w-0 flex-col bg-[oklch(var(--shell-canvas))] focus-visible:outline-offset-[-2px]"
      ref={section}
      // Focusable by script alone: the conversation holds the focus between the rail and the composer.
      tabIndex={-1}
    >
      <Top
        {...props}
        headerEnd={
          <>
            <FindButton find={find} />
            {headerEnd}
          </>
        }
      />
      <FindBar find={find} />
      <ReadNotice onReload={onReload} read={subject.read} />
      {/* The question card moves from the empty conversation into the transcript; its pick stays. */}
      <AnswerDraftsProvider>
        {find.messages.length === 0 ? (
          <EmptyConversation {...props} />
        ) : (
          <Transcript
            cards={subject.kind === "project"}
            commandNames={runnableNamesOf(harness?.list)}
            files={files}
            findHit={find.hit}
            findQuery={find.query}
            hrefOf={hrefOf}
            key={find.older ? "history-window" : "live-history"}
            mentions={mentions}
            messages={find.messages}
            onAnswer={onAnswer}
            onArchive={onArchiveSession}
            onFork={onFork}
            onJumpLatest={find.older ? find.close : undefined}
            onOpenFile={onOpenFile}
            onOpenSession={onOpenSession}
            onRetry={onRetry}
            onStop={onStopSession}
            readFile={readFile}
            running={subject.running}
            turn={subject.turn}
          />
        )}
      </AnswerDraftsProvider>
      <Foot
        {...props}
        onJump={() => {
          jumpIn(section);
        }}
        onLeave={() => {
          focusConversation(section);
        }}
      />
    </section>
  );
};
