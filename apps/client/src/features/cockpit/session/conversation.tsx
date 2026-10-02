import { type ComponentRef, type ReactNode, useRef } from "react";

import type { SessionViewItem } from "@maiaos/client-core/session-attach";
import type {
  ConversationTurn,
  LiveState,
} from "@maiaos/client-core/session-view";
import { Text, View } from "@tamagui/core";

import {
  Badge,
  type BadgeTone,
  Heading,
  ScrollSurface,
} from "../../../ui/atoms";
import { codeLabel } from "../lists";

import { MessageText, MonoBlock } from "./message-text";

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
  truncated ? `${text} … (cut by the Node)` : text;

/** The state an item shows: running while open, otherwise how it ended. */
const itemState = ({ status }: SessionViewItem) =>
  status === "open" ? "running" : status;

type ItemOf<TKind extends SessionViewItem["item"]["kind"]> = Extract<
  SessionViewItem["item"],
  { readonly kind: TKind }
>;

function Approval({
  entry,
  item,
}: {
  readonly entry: SessionViewItem;
  readonly item: ItemOf<"approval_request">;
}) {
  const { status, text } = entry;
  const pending = item.decision === undefined && status === "open";
  return (
    <Entry
      author="Approval requested"
      status={item.decision ?? (pending ? "pending" : status)}
    >
      <MessageText text={text} />
      {pending ? (
        <Text color="$mutedForeground" fontSize="$meta" role="status">
          Pending approval. Answering approvals from Desktop arrives with the
          approvals operations; nothing is decided here.
        </Text>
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
    <Entry author={author} status={itemState(entry)}>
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

/** One streamed item, by kind; every field renders as text. */
function Item({
  agent,
  entry,
}: {
  readonly agent: string;
  readonly entry: SessionViewItem;
}) {
  const { item } = entry;
  const state = itemState(entry);
  switch (item.kind) {
    case "message":
      return (
        <Entry
          author={item.role === "user" ? "You" : agent}
          {...(state === "completed" ? {} : { status: state })}
        >
          <MessageText text={shown(entry)} />
        </Entry>
      );
    case "reasoning":
      return (
        <Entry author="Reasoning summary">
          <MessageText muted text={shown(entry)} />
        </Entry>
      );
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
        <Entry author="Changed files" status={state}>
          <MonoBlock label="Changed files">{fileLines(item)}</MonoBlock>
        </Entry>
      );
    case "approval_request":
      return <Approval entry={entry} item={item} />;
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
    case "usage":
      return null;
  }
}

/** One turn: its prompt (when no streamed item carries it) and its items. */
function TurnEntry({
  agent,
  turn,
}: {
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
        <Item agent={agent} entry={entry} key={entry.itemId} />
      ))}
      {turn.items.length === 0 ? (
        <Entry author={agent} status={turn.status}>
          <MessageText
            muted={turn.responseText === undefined}
            text={turn.responseText ?? turn.failureReason ?? "No reply yet."}
          />
        </Entry>
      ) : undefined}
      {settled === undefined || turn.items.length === 0 ? undefined : (
        <Badge tone={tone(settled)}>{`Turn ${codeLabel(settled)}`}</Badge>
      )}
    </View>
  );
}

const LIVE_LINES: Readonly<Record<LiveState["status"], string>> = {
  connecting: "Connecting to the live stream…",
  ended: "The live stream ended",
  live: "Live",
  reconnecting: "Reconnecting to the live stream after its cursor…",
  unavailable: "Final replies only on this client",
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
    >
      {children}
    </ScrollSurface>
  );
}

/** The turns as a conversation on one flat content surface. */
export function Conversation({
  agent,
  live,
  loading,
  scroll,
  turns,
}: {
  readonly agent: string;
  readonly live?: LiveState;
  readonly loading: boolean;
  /** Scroll on its own, following new items while the reader is at the end. */
  readonly scroll: boolean;
  readonly turns: readonly ConversationTurn[];
}) {
  const body = (
    <>
      {loading ? <Text role="status">Loading Session…</Text> : undefined}
      {!loading && turns.length === 0 ? (
        <Text color="$mutedForeground">No turns yet.</Text>
      ) : undefined}
      {turns.map((turn) => (
        <TurnEntry agent={agent} key={turn.turnId} turn={turn} />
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
      flex={1}
      gap="$space2"
      minHeight={240}
      padding="$space4"
      role="region"
    >
      <View alignItems="center" flexDirection="row" gap="$space2">
        <Heading
          color="$foreground"
          flex={1}
          fontSize="$body"
          fontWeight="600"
          level={4}
        >
          Conversation
        </Heading>
        <LiveLine {...(live === undefined ? {} : { live })} />
      </View>
      {scroll ? <FollowingScroll>{body}</FollowingScroll> : body}
    </View>
  );
}
