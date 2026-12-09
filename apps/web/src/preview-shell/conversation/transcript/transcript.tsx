"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { ArrowDown } from "lucide-react";

import { WindowedList } from "../../../windowed-list";
import type {
  ConversationMessage,
  ForkPoint,
  ReadAttachedFile,
  TurnState,
} from "../..";
import { RequestPeekCard } from "../../requests";
import { type Answer, AnswerCard } from "../answer";
import {
  FindRow,
  type HistoryMatch,
  historyTextOf,
  messageKeyOf,
} from "../find";
import {
  hasHtmlPreview,
  type LinkContext,
  MessageFrame,
  MessageRuntimeProvider,
  useAnchoredMessage,
} from "../message";
import type { MentionSource } from "../multiplayer";

import { keepScrollTabStop } from "./browser";
import { ChildRow, type ChildRowProps } from "./child-row";
import { type FlowItem, flowOf, type Gap, isAway } from "./flow";
import {
  AssistantMessage,
  PersonMessage,
  ReceiptLine,
  speakerOf,
} from "./messages";
import { TurnNotice } from "./notice";
import { SettledStep, type StepFind, StepGroup, StepRow } from "./step-row";
import { ThreadCard } from "./thread-card";

export type TranscriptProps = Pick<
  ChildRowProps,
  "hrefOf" | "onArchive" | "onStop"
> &
  Pick<LinkContext, "files" | "onOpenFile"> & {
    /** Shows each child Session as a card, as in a Project chat; absent shows the inline row. */
    readonly cards?: boolean;
    /** The commands the Session runs: a person's message that starts with one shows it as a chip. */
    readonly commandNames?: ReadonlySet<string> | undefined;
    readonly findHit?: HistoryMatch;
    readonly findQuery?: string;
    /** What mentions can name and who is who: chips in the text, the authors' faces. Absent shows plain text. */
    readonly mentions?: MentionSource;
    readonly messages: readonly ConversationMessage[];
    /** Called with what the person answers on the question card; absent shows the question as text. */
    readonly onAnswer?: (answer: Answer) => void;
    /** Starts a new Session at a message's turn: Fork, Retry or Edit from its actions; absent leaves them disabled. */
    readonly onFork?: (point: ForkPoint) => void;
    /** Back to the live transcript from a find window. */
    readonly onJumpLatest?: () => void;
    /** Called with the child Session's id when the person opens its row. */
    readonly onOpenSession?: (sessionId: string) => void;
    /** Sends a message the Node refused again, by its id; absent shows no Retry. */
    readonly onRetry?: (messageId: string) => void;
    /** Reads a page or drawing a person's message carried; absent shows its name alone. */
    readonly readFile?: ReadAttachedFile;
    /** Ids of the child Sessions that run now; their rows show the spinner. */
    readonly running?: readonly string[];
    readonly turn: TurnState;
  };

const NO_RUNNING: readonly string[] = [];

/**
 * The turn's notice under the last message, or under the empty state of a
 * conversation with none: a Session waiting on the person, failed or working
 * shows it either way. A prompt the Node holds becomes its request card, read
 * and answered in place; a question with options the data carries becomes an
 * answer card.
 */
export const TurnFooter = ({
  onAnswer,
  turn,
}: Pick<TranscriptProps, "onAnswer" | "turn">) => {
  if (turn.kind === "idle") return null;
  if (turn.kind === "question" && turn.wait?.requestId !== undefined)
    return (
      <div
        className="mt-4 rounded-xl outline-none focus:ring-2 focus:ring-[oklch(var(--shell-text-primary))]"
        data-turn-footer=""
        tabIndex={-1}
      >
        <RequestPeekCard wait={turn.wait} />
      </div>
    );
  const options = turn.kind === "question" ? turn.options : undefined;
  return (
    <div
      className="mt-4 rounded-xl outline-none focus:ring-2 focus:ring-[oklch(var(--shell-text-primary))]"
      data-turn-footer=""
      tabIndex={-1}
    >
      {turn.kind === "question" &&
      options !== undefined &&
      options.length > 0 &&
      onAnswer !== undefined ? (
        <AnswerCard
          onAnswer={onAnswer}
          options={options}
          question={turn.question}
          recommended={turn.recommended}
        />
      ) : (
        <TurnNotice turn={turn} />
      )}
    </div>
  );
};

const GAPS: Readonly<Record<Gap, string>> = {
  child: "",
  "child-first": "mt-2.5",
  none: "",
  paragraph: "mt-3",
  turn: "mt-[var(--shell-turn-gap)]",
  "turn-user": "mt-[var(--shell-turn-gap-user)]",
};

/** Cards are boxes: they sit a little apart where inline rows stack tight. */
const gapClassOf = (gap: Gap, cards: boolean) =>
  cards && (gap === "child" || gap === "child-first") ? "mt-2" : GAPS[gap];

type EntryProps = Pick<
  ChildRowProps,
  "hrefOf" | "onArchive" | "onOpen" | "onStop"
> & {
  readonly cards: boolean;
  readonly commandNames?: ReadonlySet<string> | undefined;
  /** A find's query, and its current match when it lies in this entry. */
  readonly find?: StepFind;
  /** The place of the message in the conversation, for its actions. */
  readonly index: number;
  readonly item: FlowItem;
  readonly links: Pick<LinkContext, "files" | "onOpenFile">;
  readonly mentions?: MentionSource;
  readonly messages: readonly ConversationMessage[];
  readonly onFork?: (point: ForkPoint) => void;
  readonly onRetry?: (messageId: string) => void;
  readonly readFile?: ReadAttachedFile;
  readonly running: readonly string[];
  /** The message a find's hit or a link names: a step group that holds it shows it open. */
  readonly shown?: string | undefined;
};

const Entry = ({
  cards,
  commandNames,
  find,
  index,
  item,
  links,
  mentions,
  messages,
  onFork,
  onRetry,
  readFile,
  running,
  shown,
  ...row
}: EntryProps) => {
  const { connector, message, steps } = item;
  if (steps !== undefined)
    return <StepGroup find={find} shown={shown} steps={steps} />;
  if (message.kind === "child-session") {
    const props = {
      running: running.includes(message.session.id),
      session: message.session,
      ...row,
    };
    return cards ? (
      <ThreadCard {...props} />
    ) : (
      <ChildRow connector={connector} {...props} />
    );
  }
  if (message.kind === "approval")
    return <SettledStep approval={message.approval} />;
  if (message.kind === "receipt") return <ReceiptLine text={message.text} />;
  if (message.kind === "tool") return <StepRow step={message} />;
  const frame = {
    index,
    label: speakerOf(mentions, message),
    messages,
    ...(onFork === undefined ? {} : { onFork }),
  };
  return message.kind === "person" ? (
    <MessageFrame {...frame} side="end">
      <PersonMessage
        {...links}
        commandNames={commandNames}
        mentions={mentions}
        message={message}
        {...(readFile === undefined ? {} : { readFile })}
        {...(onRetry === undefined || message.delivery?.status !== "failed"
          ? {}
          : {
              onRetry: () => {
                onRetry(message.id);
              },
            })}
      />
    </MessageFrame>
  ) : (
    <MessageFrame {...frame} side="start">
      <AssistantMessage {...links} mentions={mentions} message={message} />
    </MessageFrame>
  );
};

/** The button that scrolls back to the newest message once the person has scrolled up. */
const JumpToLatest = ({ onJump }: { readonly onJump: () => void }) => (
  <button
    className="absolute bottom-3 left-1/2 inline-flex h-8 -translate-x-1/2 items-center gap-x-1.5 rounded-full border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] px-3 text-[length:var(--shell-fs-row)] text-[oklch(var(--shell-text-primary))] shadow-sm outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]"
    onClick={onJump}
    type="button"
  >
    <ArrowDown aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.5} />
    Jump to latest
  </button>
);

/** Gives the scroller a tab stop while its turns overflow. */
const useScroll = () => {
  const scroller = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  useEffect(() => {
    const element = scroller.current;
    return element === null ? undefined : keepScrollTabStop(element);
  }, []);
  return { away, scroller, setAway };
};

/** A message's height before it renders, in px: the list measures each one once it shows. */
const MESSAGE_ESTIMATE = 120;

const keyOfItem = ({ message }: FlowItem) => message.id;

const SearchableEntry = ({
  entry,
  hit,
  query,
}: {
  readonly entry: Parameters<typeof Entry>[0];
  readonly hit?: HistoryMatch;
  readonly query?: string;
}) => {
  const { message, steps } = entry.item;
  if (steps !== undefined) return <Entry {...entry} find={{ hit, query }} />;
  const text = historyTextOf(message);
  return text === undefined || query === undefined || query === "" ? (
    <Entry {...entry} />
  ) : (
    <FindRow hit={hit} query={query} text={text}>
      <Entry {...entry} />
    </FindRow>
  );
};

/**
 * The scroller and its messages, inside the message runtime: the messages
 * near the viewport render (`WindowedList`), and the one a link names stays
 * rendered so the link can reach it.
 */
const entryPropsOf = ({
  cards = false,
  commandNames,
  files,
  hrefOf,
  mentions,
  messages,
  onArchive,
  onFork,
  onOpenFile,
  onOpenSession,
  onRetry,
  onStop,
  readFile,
  running = NO_RUNNING,
}: TranscriptProps) => ({
  cards,
  commandNames,
  hrefOf,
  links: { files, onOpenFile },
  mentions,
  messages,
  onArchive,
  onFork,
  onOpen: onOpenSession,
  onRetry,
  onStop,
  readFile,
  running,
});

const Conversation = (props: TranscriptProps) => {
  const { findHit, findQuery, messages, onAnswer, onJumpLatest, turn } = props;
  const { away, scroller, setAway } = useScroll();
  const anchored = useAnchoredMessage();
  const found = findHit === undefined ? undefined : messageKeyOf(findHit);
  const working = turn.kind === "working";
  const flow = useMemo(
    () => flowOf(messages, { previews: hasHtmlPreview, working }),
    [messages, working],
  );
  const named = found ?? anchored;
  const holder = flow.find(({ steps }) => steps?.some(({ id }) => id === named))
    ?.message.id;
  const kept = holder ?? named;
  const shared = { ...entryPropsOf(props), shown: named };
  return (
    <div className="relative min-h-0 flex-1">
      <div
        aria-label="Conversation"
        className="absolute inset-0 flex flex-col-reverse overflow-y-auto overscroll-contain"
        onScroll={(event) => {
          setAway(isAway(event.currentTarget.scrollTop));
        }}
        ref={scroller}
        role="log"
      >
        <div className="mx-auto mb-auto w-full max-w-[56rem] px-[var(--shell-chat-pad-x)] py-3 md:py-6">
          <WindowedList
            estimate={MESSAGE_ESTIMATE}
            fromEnd
            items={flow}
            {...(kept === undefined ? {} : { keep: kept })}
            keyOf={keyOfItem}
            renderItem={(item, index) => (
              <div className={gapClassOf(item.gap, shared.cards)}>
                <SearchableEntry
                  entry={{ ...shared, index, item }}
                  hit={
                    found !== undefined && kept === item.message.id
                      ? findHit
                      : undefined
                  }
                  query={findQuery}
                />
              </div>
            )}
            scroller={scroller}
          />
          <TurnFooter onAnswer={onAnswer} turn={turn} />
        </div>
      </div>
      {away || onJumpLatest !== undefined ? (
        <JumpToLatest
          onJump={
            onJumpLatest ??
            (() => {
              scroller.current?.scrollTo({ top: 0 });
            })
          }
        />
      ) : null}
    </div>
  );
};

/**
 * The messages of a conversation. The scroller runs in reverse, so it keeps
 * the latest message in view as text arrives until the person scrolls up; then
 * "Jump to latest" appears. A short conversation sits at the top.
 */
export const Transcript = (props: TranscriptProps) => (
  <MessageRuntimeProvider>
    <Conversation {...props} />
  </MessageRuntimeProvider>
);
