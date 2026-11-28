"use client";

import type { KeyboardEvent, ReactNode } from "react";

import type { SendMode, TurnState } from "../..";
import { MentionMenu } from "../../mentions";
import { ComposerSkills } from "../../skills";
import { CommandMenu, hintOf, type Reach, resolveCommand } from "../commands";
import { DraftChips, type MentionSource } from "../multiplayer";

import { ComposerField } from "./field";
import {
  AttachButton,
  type ComposerRefusal,
  Lead,
  QueuedList,
  type QueuedRow,
  RefusalLine,
  SendControls,
} from "./parts";
import {
  actionOf,
  type ComposerAction,
  enterIntent,
  leavesComposer,
  otherMode,
  placeholderOf,
  textToSend,
} from "./send-intent";
import { pressOf } from "./use-menu";
import { useMenus } from "./use-menus";

export type ComposerProps = {
  readonly draft: string;
  /** Puts the cursor in the field when the composer first appears. */
  readonly focusOnMount?: boolean;
  /** What `@`, `#` and `~` can name, and who is looking; absent types them as plain text. */
  readonly mentions?: MentionSource;
  /** Opens the attachment chooser; absent leaves the "+" off. */
  readonly onAttach?: () => void;
  /** Sees each key press first, as a picker field's Alt chord; one it takes (`preventDefault`) goes no further. */
  readonly onChord?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  readonly onDraftChange: (value: string) => void;
  /** Takes the focus back on a bare Esc (no menu open), so the frame's single keys act again; absent leaves Esc to the field. */
  readonly onLeave?: () => void;
  /** Removes a queued message by its turn id; absent shows the queue without Remove. */
  readonly onRemoveQueued?: (id: string) => void;
  /** Sends the text; while a turn runs, `mode` says whether it queues behind it or steers it. */
  readonly onSend: (text: string, mode?: SendMode) => void;
  /** Starts the Session in the background on Mod+Enter, keeping this draft page; absent makes Mod+Enter send. */
  readonly onSendInBackground?: (text: string) => void;
  readonly onStop?: () => void;
  /** Switches what Enter does while a turn runs; absent shows no switch. */
  readonly onToggleMode?: () => void;
  /** The messages waiting behind the running turn. */
  readonly queued?: readonly QueuedRow[];
  /** What a command can do here. Absent means nothing, so "/" types as plain text. */
  readonly reach?: Reach;
  /** The Node would refuse what this send starts (no room): the line says why and Send waits until a read again finds room. */
  readonly refusal?: ComposerRefusal;
  /** A message with this draft's text is on its way: the button waits, so it never goes twice. */
  readonly sending?: boolean;
  /** What Enter does with a message while a turn runs; queue when absent. */
  readonly sendMode?: SendMode;
  /** Who the message goes to, after "To:". Absent shows no line. */
  readonly target?: ReactNode;
  /** The target is the Project a new chat's first message starts a Session in: the line reads "New Session in". */
  readonly targetIsNew?: boolean;
  readonly turn: TurnState;
};

const NO_QUEUE: readonly QueuedRow[] = [];

const NO_REACH: Reach = { command: false, panel: false };

const POPOVER = "absolute inset-x-0 bottom-full z-10 mb-2 [&>*]:max-w-full";

/** The command menu or the mention menu, whichever is open, above the composer. */
const Popovers = ({
  menus,
}: {
  readonly menus: ReturnType<typeof useMenus>;
}) => {
  const { commands, commandsId, mention, mentionsId, showMention } = menus;
  return (
    <>
      {commands.items.length === 0 ? null : (
        <CommandMenu
          active={commands.active}
          id={commandsId}
          items={commands.items}
          onPick={(spec) => {
            commands.pick(spec);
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

/** A bare Esc hands the focus back (`onLeave`); true when it did. */
const left = (
  event: KeyboardEvent<HTMLTextAreaElement>,
  onLeave?: () => void,
): boolean => {
  const press = {
    altKey: event.altKey,
    ctrlKey: event.ctrlKey,
    isComposing: event.nativeEvent.isComposing,
    key: event.key,
    metaKey: event.metaKey,
    shiftKey: event.shiftKey,
  };
  if (onLeave === undefined || !leavesComposer(press)) return false;
  event.preventDefault();
  onLeave();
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
  if (intent === "send") onSend(textToSend(draft), mode);
  if (intent === "alternate") onSend(textToSend(draft), otherMode(mode));
  if (intent === "background") onSendInBackground?.(textToSend(draft));
};

/**
 * The message box: "+" on the left, the field that grows to a limit and then
 * scrolls, and a round Send button on the right, with Stop and the queue
 * or steer switch beside it while a turn runs. Enter sends, Mod+Enter
 * sends the other way while a turn runs or starts in the background where
 * the page allows it, and Shift+Enter breaks the line. A line that starts
 * with "/" opens the command menu when commands are in reach, and an
 * `@`, `#` or `~` opens the mention menu when mentions are; the mentions a
 * draft names show as chips above the field.
 */
export const Composer = (props: ComposerProps) => {
  const {
    draft,
    focusOnMount = false,
    mentions,
    onAttach,
    onChord,
    onDraftChange,
    onLeave,
    onRemoveQueued,
    onSend,
    queued = NO_QUEUE,
    reach = NO_REACH,
    refusal,
    sending = false,
    sendMode = "queue",
    target,
    targetIsNew,
    turn,
  } = props;
  const menus = useMenus({ draft, mentions, onDraftChange, onSend, reach });
  const { commands, links, onCaret, onKey, placeAt } = menus;
  const { onChange } = commands;
  const outcome = resolveCommand(draft, reach);
  const running = turn.kind === "working";
  const mode = running ? sendMode : "queue";
  const held =
    outcome.kind === "needs-args" || sending || refusal !== undefined;
  const action = actionOf(draft, held);
  const handleKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    onChord?.(event);
    if (event.defaultPrevented || onKey(event) || left(event, onLeave)) return;
    sendOnKey(event, { ...props, action, mode, running });
  };
  return (
    <div className="relative flex flex-col gap-y-1">
      <Popovers menus={menus} />
      <QueuedList onRemove={onRemoveQueued} rows={queued} />
      <ComposerSkills draft={draft} />
      <Lead
        hint={outcome.kind === "needs-args" ? hintOf(outcome.spec) : undefined}
        target={target}
        targetIsNew={targetIsNew}
      />
      <RefusalLine refusal={refusal} />
      {mentions === undefined ? null : (
        <DraftChips draft={draft} source={mentions} />
      )}
      <div className="flex min-h-[var(--shell-composer-h)] items-end gap-x-2 rounded-[var(--shell-composer-radius)] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] px-3 focus-within:border-[oklch(var(--shell-text-muted))]">
        <AttachButton onAttach={onAttach} />
        <ComposerField
          {...links}
          draft={draft}
          focusOnMount={focusOnMount}
          onCaret={onCaret}
          onChange={onChange}
          onKeyDown={handleKey}
          placeAt={placeAt}
          placeholder={placeholderOf(turn, mode)}
        />
        <SendControls
          {...props}
          action={action}
          mode={mode}
          running={running}
        />
      </div>
    </div>
  );
};
