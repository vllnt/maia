import { type ComponentRef, memo, type ReactNode, useRef } from "react";

import type { SessionViewItem } from "@maiaos/client-core/session-attach";
import type {
  ConversationTurn,
  LiveState,
} from "@maiaos/client-core/session-view";
import { Text, View } from "@tamagui/core";

import {
  Badge,
  type BadgeTone,
  Button,
  ScrollSurface,
} from "../../../ui/atoms";
import { codeLabel } from "../lists";

import { MessageText, MonoBlock } from "./message-text";
import { sameTurnEntry } from "./turn-memo";

const tone = (status: string): BadgeTone => {
  if (status === "completed") return "positive";
  if (
    status === "failed" ||
    status === "declined" ||
    status === "outcome-unknown"
  )
    return "danger";
  if (status === "interrupted" || status === "incomplete") return "warning";
  return "neutral";
};

/** A muted author line, an optional state and the entry's body. */
function Entry({
  author,
  children,
  status,
}: {
  readonly author: string;
  readonly children: ReactNode;
  readonly status?: string;
}) {
  return (
    <View gap="$space1">
      <View alignItems="center" flexDirection="row" gap="$space2">
        <Text color="$mutedForeground" fontSize="$meta">
          {author}
        </Text>
        {status === undefined ? undefined : (
          <Badge tone={tone(status)}>{codeLabel(status)}</Badge>
        )}
      </View>
      {children}
    </View>
  );
}

/** An item's text so far, marked when the Node cut it at its bound. */
const shown = ({ text, truncated }: SessionViewItem) =>
  truncated ? `${text} … (truncated)` : text;

/** The state an item shows: running while open, how it ended otherwise. */
const itemState = ({ status }: SessionViewItem) =>
  status === "open" ? "running" : status;

const NOTABLE = new Set([
  "declined",
  "failed",
  "incomplete",
  "interrupted",
  "outcome-unknown",
]);

/** A badge for an item that did not finish plainly; none otherwise. */
const unusual = (entry: SessionViewItem) => {
  const state = itemState(entry);
  return NOTABLE.has(state) ? { status: state } : {};
};

type ItemOf<TKind extends SessionViewItem["item"]["kind"]> = Extract<
  SessionViewItem["item"],
  { readonly kind: TKind }
>;

/** Answers one approval; the native sheet confirms before the answer leaves. */
export type ApprovalAnswer = (
  approvalId: string,
  decision: "approve" | "deny",
) => void;

/** What the conversation can do besides showing items. */
export type ConversationActions = {
  /** An action is running; the answer buttons wait for it. */
  readonly busy: boolean;
  readonly onApproval: ApprovalAnswer;
};

function Approval({
  actions,
  entry,
  item,
}: {
  readonly actions?: ConversationActions;
  readonly entry: SessionViewItem;
  readonly item: ItemOf<"approval_request">;
}) {
  const { status, text } = entry;
  const { approvalId, decision } = item;
  const pending = decision === undefined && status === "open";
  return (
    <Entry
      author="Approval requested"
      status={decision ?? (pending ? "pending" : status)}
    >
      <MessageText text={text} />
      {pending && approvalId !== undefined && actions !== undefined ? (
        <View flexDirection="row" gap="$space2">
          <Button
            disabled={actions.busy}
            onPress={() => {
              actions.onApproval(approvalId, "approve");
            }}
            size="compact"
            variant="primary"
          >
            Approve
          </Button>
          <Button
            disabled={actions.busy}
            onPress={() => {
              actions.onApproval(approvalId, "deny");
            }}
            size="compact"
          >
            Deny
          </Button>
        </View>
      ) : undefined}
    </Entry>
  );
}

/** A tool call or a command: its call line, then its output so far. */
function Call({
  author,
  call,
  entry,
}: {
  readonly author: string;
  readonly call?: { readonly label: string; readonly text: string };
  readonly entry: SessionViewItem;
}) {
  return (
    <Entry author={author} {...unusual(entry)}>
      {call === undefined ? undefined : (
        <MonoBlock label={call.label}>{call.text}</MonoBlock>
      )}
      {entry.text === "" ? undefined : (
        <MonoBlock label="Output">{shown(entry)}</MonoBlock>
      )}
    </Entry>
  );
}

const commandAuthor = ({ exitCode }: ItemOf<"command">) =>
  exitCode === undefined ? "Command" : `Command · exit ${String(exitCode)}`;

const fileLines = ({ changes }: ItemOf<"file_change">) =>
  changes.map(({ change, path }) => `${change.padEnd(6)} ${path}`).join("\n");

/** A message, or the visible reasoning summary, as Markdown text. */
function Words({
  agent,
  entry,
  item,
}: {
  readonly agent: string;
  readonly entry: SessionViewItem;
  readonly item: ItemOf<"message"> | ItemOf<"reasoning">;
}) {
  if (item.kind === "reasoning")
    return (
      <Entry author="Reasoning summary">
        <MessageText muted text={shown(entry)} />
      </Entry>
    );
  return (
    <Entry author={item.role === "user" ? "You" : agent} {...unusual(entry)}>
      <MessageText text={shown(entry)} />
    </Entry>
  );
}

/**
 * One streamed item, by kind; every field renders as text. Memoized: a
 * frame keeps every item it did not touch, and those skip rendering. An
 * approval gets the actions and no other item does, so the busy flag
 * re-renders approvals, not the rest.
 */
const Item = memo(function Item({
  actions,
  agent,
  entry,
}: {
  readonly actions?: ConversationActions;
  readonly agent: string;
  readonly entry: SessionViewItem;
}) {
  const { item } = entry;
  switch (item.kind) {
    case "message":
    case "reasoning":
      return <Words agent={agent} entry={entry} item={item} />;
    case "tool_call":
      return (
        <Call
          author={`Tool · ${item.name}`}
          {...(item.arguments === undefined
            ? {}
            : { call: { label: "Arguments", text: item.arguments } })}
          entry={entry}
        />
      );
    case "command":
      return (
        <Call
          author={commandAuthor(item)}
          call={{ label: "Command", text: `$ ${item.command}` }}
          entry={entry}
        />
      );
    case "file_change":
      return (
        <Entry author="Changed files" {...unusual(entry)}>
          <MonoBlock label="Changed files">{fileLines(item)}</MonoBlock>
        </Entry>
      );
    case "approval_request":
      return (
        <Approval
          {...(actions === undefined ? {} : { actions })}
          entry={entry}
          item={item}
        />
      );
    case "error":
      return (
        <Entry
          author="Error"
          status={item.retrying === true ? "retrying" : "failed"}
        >
          <Text color="$errorForeground" fontSize="$control" userSelect="text">
            {item.message}
          </Text>
        </Entry>
      );
    case "html":
    case "usage":
      return null;
  }
});

/**
 * One turn: its prompt (when no streamed item carries it) and its items.
 * Memoized by content: a frame re-renders the turn it changed, not the rest.
 */
const TurnEntry = memo(function TurnEntry({
  actions,
  agent,
  turn,
}: {
  readonly actions?: ConversationActions;
  readonly agent: string;
  readonly turn: ConversationTurn;
}) {
  const settled =
    turn.status !== "running" && turn.status !== "completed"
      ? turn.status
      : undefined;
  return (
    <View gap="$space3" paddingVertical="$space2">
      {turn.input === undefined ? undefined : (
        <Entry author="You">
          <MessageText text={turn.input} />
        </Entry>
      )}
      {turn.items.map((entry) => (
        <Item
          {...(actions === undefined || entry.item.kind !== "approval_request"
            ? {}
            : { actions })}
          agent={agent}
          entry={entry}
          key={entry.itemId}
        />
      ))}
      {turn.items.length === 0 ? (
        <Entry
          author={agent}
          {...(NOTABLE.has(turn.status) ? { status: turn.status } : {})}
        >
          <MessageText
            muted={turn.responseText === undefined}
            text={turn.responseText ?? turn.failureReason ?? "No reply yet."}
          />
        </Entry>
      ) : undefined}
      {settled === undefined || turn.items.length === 0 ? undefined : (
        <Badge tone={tone(settled)}>
          {`Turn ${settled.replaceAll("-", " ")}`}
        </Badge>
      )}
    </View>
  );
}, sameTurnEntry);

const LIVE_LINES: Readonly<Record<LiveState["status"], string>> = {
  connecting: "Connecting…",
  ended: "Stream ended",
  live: "Live",
  reconnecting: "Reconnecting…",
  unavailable: "Final replies only",
};

/** Where the item stream stands, as a polite status line. */
function LiveLine({ live }: { readonly live?: LiveState }) {
  if (live === undefined) return null;
  const line = LIVE_LINES[live.status];
  return (
    <Text
      aria-live="polite"
      color="$mutedForeground"
      fontSize="$meta"
      role="status"
    >
      {live.failure === undefined || live.status !== "ended"
        ? line
        : `${line}: ${live.failure}`}
    </Text>
  );
}

/** Within this distance of the end, new content keeps the view at the end. */
const FOLLOW_SLACK = 48;

/**
 * Scrolls to the end as items stream in, unless the reader scrolled up to
 * read; returning to the end resumes following.
 */
function FollowingScroll({ children }: { readonly children: ReactNode }) {
  const scroll = useRef<ComponentRef<typeof ScrollSurface>>(null);
  const following = useRef(true);
  return (
    <ScrollSurface
      accessibilityLabel="Turns"
      flex={1}
      onContentSizeChange={() => {
        if (following.current) scroll.current?.scrollToEnd({ animated: false });
      }}
      onScroll={({ nativeEvent }) => {
        const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
        following.current =
          contentOffset.y + layoutMeasurement.height >=
          contentSize.height - FOLLOW_SLACK;
      }}
      ref={scroll}
      scrollEventThrottle={100}
      // Keyboard users scroll the turns, which hold no focusable control.
      tabIndex={0}
    >
      {children}
    </ScrollSurface>
  );
}

/** The turns as a conversation on one flat content surface. */
export function Conversation({
  actions,
  agent,
  live,
  loading,
  pruned,
  scroll,
  turns,
}: {
  readonly actions?: ConversationActions;
  readonly agent: string;
  readonly live?: LiveState;
  /** True while the first read loads. */
  readonly loading: boolean;
  /** The Node pruned earlier history, so the turns start part way. */
  readonly pruned: boolean;
  /** Scroll on its own, following new items while the reader is at the end. */
  readonly scroll: boolean;
  readonly turns: readonly ConversationTurn[];
}) {
  const body = (
    <>
      {loading ? <Text role="status">Loading…</Text> : undefined}
      {!loading && !pruned && turns.length === 0 ? (
        <Text color="$mutedForeground">No messages yet.</Text>
      ) : undefined}
      {turns.map((turn) => (
        <TurnEntry
          {...(actions === undefined ? {} : { actions })}
          agent={agent}
          key={turn.turnId}
          turn={turn}
        />
      ))}
    </>
  );
  return (
    <View
      aria-label="Conversation"
      backgroundColor="$card"
      borderColor="$border"
      borderRadius="$panel"
      borderWidth={1}
      flex={scroll ? 1 : undefined}
      gap="$space2"
      minHeight={scroll ? 0 : undefined}
      padding="$space4"
      role="region"
    >
      <View alignItems="center" flexDirection="row" gap="$space2">
        <View flex={1} />
        <LiveLine {...(live === undefined ? {} : { live })} />
      </View>
      {/* Above the scroll surface, so following new turns never hides it. */}
      {pruned ? (
        <Text color="$mutedForeground" role="status">
          Earlier history was pruned.
        </Text>
      ) : undefined}
      {scroll ? <FollowingScroll>{body}</FollowingScroll> : body}
    </View>
  );
}
