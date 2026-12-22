"use client";

import type { KeyboardEvent, ReactNode } from "react";

import type { SendMode, TurnState } from "../..";
import type { HarnessCommands } from "../../chat-tools";
import { MentionMenu } from "../../mentions";
import { ComposerSkills } from "../../skills";
import type { ComposerAttach } from "../attachments";
import {
  CommandMenu,
  heldHintOf,
  type Reach,
  resolveCommand,
} from "../commands";
import { DraftChips, type MentionSource } from "../multiplayer";
import { type QueueActions, QueuedList, type QueuedRow } from "../queue";

import {
  ActionButton,
  type ComposerRefusal,
  Lead,
  ModeSwitch,
  RefusalLine,
} from "./parts";
import { pressOf } from "./parts";
import { useMenus } from "./parts";
import { ComposerField } from "./send-intent";
import { FileBox } from "./send-intent";
import {
  actionOf,
  type ComposerAction,
  type ComposerBusy,
  enterIntent,
  fitsOneLine,
  leavesComposer,
  otherMode,
  placeholderOf,
  stopsTurn,
  textToSend,
} from "./send-intent";

export type ComposerProps = {
  /** The files the next message carries and the "+" that adds them; absent leaves the "+" off. */
  readonly attach?: ComposerAttach;
  readonly busy?: ComposerBusy;
  /** The Session waits on an approval the text declines: the field invites feedback. */
  readonly declining?: boolean;
  readonly draft: string;
  /** Puts the cursor in the field when the composer first appears. */
  readonly focusOnMount?: boolean;
  /** The Session executor's commands: the menu lists them after Maia's, and a line naming one never sends as text. */
  readonly harness?: HarnessCommands;
  /** What `@`, `#` and `~` can name, and who is looking; absent types them as plain text. */
  readonly mentions?: MentionSource;
  /** Sees each key press first, as a picker field's Alt chord; one it takes (`preventDefault`) goes no further. */
  readonly onChord?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  readonly onDraftChange: (value: string) => void;
  /** Takes the focus back on a bare Esc (no menu open), so the frame's single keys act again; absent leaves Esc to the field. */
  readonly onLeave?: () => void;
  /** Resumes a Session the Node reports as stopped. */
  readonly onResume?: () => void;
  /** Sends the text; while a turn runs, `mode` says whether it queues behind it or steers it. */
  readonly onSend: (text: string, mode?: SendMode) => void;
  /** Starts the Session in the background on Mod+Enter, keeping this draft page; absent makes Mod+Enter send. */
  readonly onSendInBackground?: (text: string) => void;
  readonly onStop?: () => void;
  /** Switches what Enter does while a turn runs; absent shows no switch. */
  readonly onToggleMode?: () => void;
  /** The chip beside Send that names and switches the model and effort; absent shows none. */
  readonly picker?: ReactNode;
  /** Send now, Edit and Remove on each queued message; absent shows the queue without them. */
  readonly queueActions?: QueueActions;
  /** The messages waiting behind the running turn. */
  readonly queued?: readonly QueuedRow[];
  /** What a command can do here. Absent means nothing, so "/" types as plain text. */
  readonly reach?: Reach;
  /** The Node would refuse what this send starts (no room): the line says why and Send waits until a read again finds room. */
  readonly refusal?: ComposerRefusal;
  /** Holds Send while the Node reads commands or saves next-turn settings. */
  readonly sendBlocked?: boolean;
  /** What Enter does with a message while a turn runs; queue when absent. */
  readonly sendMode?: SendMode;
  /** The Project a new chat's first message starts a Session in, after "New Session in". Absent shows no line. */
  readonly target?: ReactNode;
  readonly turn: TurnState;
  readonly usageLimited?: boolean;
  /** Why Send waits on this line, from the page (the Session's commands are not read yet): it says so in place of the line's own hint. */
  readonly waitHint?: string;
};

const NO_QUEUE: readonly QueuedRow[] = [];

const NO_REACH: Reach = { command: false, goal: false, panel: false };

const POPOVER = "absolute inset-x-0 bottom-full z-10 mb-2 [&>*]:max-w-full";

/** The command menu or the mention menu, whichever is open, above the composer. */
const Popovers = ({
  group,
  menus,
}: {
  readonly group?: string;
  readonly menus: ReturnType<typeof useMenus>;
}) => {
  const { commands, commandsId, mention, mentionsId, showMention } = menus;
  return (
    <>
      {commands.items.length === 0 ? null : (
        <CommandMenu
          active={commands.active}
          {...(group === undefined ? {} : { group })}
          id={commandsId}
          items={commands.items}
          onPick={(item) => {
            commands.pick(item);
          }}
        />
      )}
      {showMention ? (
        <div className={POPOVER}>
          <MentionMenu
            activeId={mention.active?.id}
            groups={mention.groups}
            id={mentionsId}
            onChoose={(target) => {
              mention.pick(target);
            }}
          />
        </div>
      ) : null}
    </>
  );
};

/** Stops the current turn or hands focus back on a bare Esc. */
const left = (
  event: KeyboardEvent<HTMLTextAreaElement>,
  onLeave?: () => void,
  onStop?: () => void,
): boolean => {
  const press = {
    altKey: event.altKey,
    ctrlKey: event.ctrlKey,
    isComposing: event.nativeEvent.isComposing,
    key: event.key,
    metaKey: event.metaKey,
    shiftKey: event.shiftKey,
  };
  const { selectionEnd, selectionStart } = event.currentTarget;
  const act =
    onStop !== undefined && stopsTurn(press, selectionStart !== selectionEnd)
      ? onStop
      : leavesComposer(press)
        ? onLeave
        : undefined;
  if (act === undefined) return false;
  event.preventDefault();
  if (!event.repeat) act();
  return true;
};

type KeySend = Pick<
  ComposerProps,
  "draft" | "onSend" | "onSendInBackground"
> & {
  readonly action: ComposerAction;
  readonly mode: SendMode;
  readonly running: boolean;
};

/** Enter sends with the mode, Mod+Enter with the other one while a turn runs, or in the background where the page allows. */
const sendOnKey = (
  event: KeyboardEvent<HTMLTextAreaElement>,
  { action, draft, mode, onSend, onSendInBackground, running }: KeySend,
) => {
  const intent = enterIntent(pressOf(event), action, {
    background: onSendInBackground !== undefined,
    running,
  });
  if (intent === "default") return;
  event.preventDefault();
  if (event.repeat) return;
  if (intent === "send") onSend(textToSend(draft), mode);
  if (intent === "alternate") onSend(textToSend(draft), otherMode(mode));
  if (intent === "background") onSendInBackground?.(textToSend(draft));
};

const controlsOf = (
  props: ComposerProps,
  { onKey }: ReturnType<typeof useMenus>,
  hint: string | undefined,
) => {
  const {
    busy,
    draft,
    onChord,
    onLeave,
    onResume,
    onSend,
    onStop,
    refusal,
    sendBlocked,
    sendMode,
    turn,
    usageLimited,
  } = props;
  const limited = usageLimited === true || turn.kind === "paused";
  const running = turn.kind === "working" && onResume === undefined && !limited;
  const mode = running ? (sendMode ?? "queue") : "queue";
  const interrupt = running && busy === undefined ? onStop : undefined;
  const onEmpty =
    onResume === undefined
      ? interrupt === undefined
        ? undefined
        : "stop"
      : "resume";
  const action = actionOf(draft, {
    blocked:
      hint !== undefined || sendBlocked === true || refusal !== undefined,
    ...(busy === undefined ? {} : { busy }),
    limited,
    ...(onEmpty === undefined ? {} : { onEmpty }),
  });
  return {
    action,
    handleKey: (event: KeyboardEvent<HTMLTextAreaElement>) => {
      onChord?.(event);
      if (
        event.defaultPrevented ||
        onKey(event) ||
        left(event, onLeave, interrupt)
      )
        return;
      sendOnKey(event, { ...props, action, mode, running });
    },
    mode,
    press: () => {
      if (action === "stop") interrupt?.();
      if (action === "resume") onResume?.();
      if (action === "send") onSend(textToSend(draft), mode);
    },
    running,
  };
};

/**
 * The message box: the field across the box's whole width, which grows to
 * a limit and then scrolls, and under it "+" on the left and one action on
 * the right, with the queue or steer switch beside it while a turn runs
 * and the model chip before them. Enter sends, Mod+Enter
 * sends the other way while a turn runs or starts in the background where
 * the page allows it, and Shift+Enter breaks the line. On a phone a short
 * one-line draft keeps the box one row high, the field between "+" and
 * the controls; the same field takes its own row once the draft outgrows
 * it (`fitsOneLine`), the queue or steer switch shows, or it invites a
 * decline, whose prompt a phone shows whole. A line that starts
 * with "/" opens the command menu when commands are in reach, and an
 * `@`, `#` or `~` opens the mention menu when mentions are; the mentions a
 * draft names show as chips above the field.
 */
export const Composer = (props: ComposerProps) => {
  const {
    attach,
    declining = false,
    draft,
    focusOnMount = false,
    harness,
    mentions,
    onToggleMode,
    picker,
    queueActions,
    queued = NO_QUEUE,
    reach = NO_REACH,
    refusal,
    target,
    turn,
    waitHint,
  } = props;
  const menus = useMenus({ ...props, reach });
  const { commands, links, onCaret, placeAt } = menus;
  const { onChange } = commands;
  const hint =
    waitHint ?? heldHintOf(resolveCommand(textToSend(draft), reach, harness));
  const { action, handleKey, mode, press, running } = controlsOf(
    props,
    menus,
    hint,
  );
  return (
    <div className="relative flex flex-col gap-y-1">
      <Popovers group={harness?.executor} menus={menus} />
      <QueuedList actions={queueActions} rows={queued} />
      <ComposerSkills draft={draft} />
      <Lead hint={hint} target={target} />
      <RefusalLine refusal={refusal} />
      {mentions === undefined ? null : (
        <DraftChips draft={draft} source={mentions} />
      )}
      <FileBox
        {...(attach === undefined ? {} : { attach })}
        compact={
          fitsOneLine(draft) &&
          !declining &&
          !(running && onToggleMode !== undefined)
        }
        controls={
          <>
            {picker}
            {running && onToggleMode !== undefined ? (
              <ModeSwitch mode={mode} onToggle={onToggleMode} />
            ) : null}
            <ActionButton action={action} mode={mode} onPress={press} />
          </>
        }
      >
        <ComposerField
          {...links}
          draft={draft}
          focusOnMount={focusOnMount}
          onCaret={onCaret}
          onChange={onChange}
          onKeyDown={handleKey}
          placeAt={placeAt}
          placeholder={placeholderOf(turn, mode, declining)}
        />
      </FileBox>
    </div>
  );
};
