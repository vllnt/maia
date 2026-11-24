import type { SessionHistoryMessage } from "@maiaos/sdk";
import { AIToolCallDisplay, cn, ScrollArea, Skeleton } from "@vllnt/ui";

import { type Fault, FAULT_MESSAGES } from "../connection";
import type { Loaded } from "../host";

import {
  type Block,
  initialOf,
  parseBody,
  type Speaker,
  speakerOf,
  turnsOf,
} from "./messages";
import type { Stream } from "./read";

/** What the transcript says while a Session has no messages. */
export const NO_MESSAGES = "No messages yet.";

const Body = ({ blocks }: { readonly blocks: readonly Block[] }) => (
  <div className="space-y-2 break-words text-foreground">
    {blocks.map((block, index) =>
      block.kind === "code" ? (
        <pre
          className="code-pill overflow-x-auto whitespace-pre p-2"
          key={index}
        >
          {block.text}
        </pre>
      ) : (
        <p className="whitespace-pre-wrap" key={index}>
          {block.segments.map(({ code, text }, position) =>
            code ? (
              <code className="code-pill" key={position}>
                {text}
              </code>
            ) : (
              text
            ),
          )}
        </p>
      ),
    )}
  </div>
);

const Avatar = ({ speaker }: { readonly speaker: Speaker }) => (
  <span
    aria-hidden="true"
    className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-sm border border-border bg-pill text-[10px] font-semibold text-muted-foreground"
  >
    {initialOf(speaker)}
  </span>
);

/** One message: avatar, speaker, the harness it came through, then its body. A tool call is the UI package's own flat block. */
const Message = ({
  executor,
  message,
}: {
  readonly executor?: string;
  readonly message: SessionHistoryMessage;
}) => {
  const speaker = speakerOf(message, executor);
  return (
    <article
      className="flex gap-3 py-2"
      data-role={message.role}
      data-testid="message"
    >
      <Avatar speaker={speaker} />
      <div className="min-w-0 flex-1 space-y-1">
        <header className="flex items-baseline gap-2">
          <span className="font-semibold text-foreground">{speaker.name}</span>
          {speaker.via === undefined ? null : (
            <span className="text-muted-foreground">via {speaker.via}</span>
          )}
        </header>
        {message.role === "tool" ? (
          <AIToolCallDisplay
            output={message.text}
            status="complete"
            toolName={speaker.name}
          />
        ) : (
          <Body blocks={parseBody(message.text)} />
        )}
        {message.truncated ? (
          <p className="text-muted-foreground">
            The Node cut this message short.
          </p>
        ) : null}
      </div>
    </article>
  );
};

const Waiting = () => (
  <div aria-busy="true" aria-label="Loading messages" className="space-y-3">
    <Skeleton className="h-5 w-2/3" />
    <Skeleton className="h-5 w-1/2" />
  </div>
);

/** A quiet line in the transcript's place: no messages, or why there is no transcript. */
const Note = ({ children }: { readonly children: string }) => (
  <p className="py-2 text-muted-foreground" role="status">
    {children}
  </p>
);

const Turns = ({
  executor,
  messages,
}: {
  readonly executor?: string;
  readonly messages: readonly SessionHistoryMessage[];
}) => (
  <>
    {turnsOf(messages).map((turn, index) => (
      <section
        className={cn("py-1", index > 0 && "border-t border-border")}
        key={turn.id}
      >
        {turn.messages.map((message) => (
          <Message executor={executor} key={message.index} message={message} />
        ))}
      </section>
    ))}
  </>
);

const content = (
  stream: Loaded<Stream, Fault>,
  executor: string | undefined,
) => {
  if (stream.status === "loading") return <Waiting />;
  if (stream.status === "failed")
    return <Note>{FAULT_MESSAGES[stream.fault]}</Note>;
  const { fault, messages } = stream.value;
  if (fault !== undefined) return <Note>{FAULT_MESSAGES[fault]}</Note>;
  return messages.length === 0 ? (
    <Note>{NO_MESSAGES}</Note>
  ) : (
    <Turns executor={executor} messages={messages} />
  );
};

/**
 * The viewport the scroll area draws lays its content from the bottom, so a
 * short thread sits beside the composer and a long one opens at its newest
 * message.
 */
const FROM_BOTTOM =
  "[&>[data-radix-scroll-area-viewport]]:flex [&>[data-radix-scroll-area-viewport]]:flex-col-reverse";

/**
 * The Session's transcript: a named region that scrolls, holding the log of
 * turns. The UI package's scroll area takes focus once the turns overflow, so
 * keys scroll them. A 1px divider separates turns.
 */
export const Transcript = ({
  executor,
  stream,
}: {
  /** The kind of the Session's executor: the harness its answers come through. */
  readonly executor?: string;
  readonly stream: Loaded<Stream, Fault>;
}) => (
  <ScrollArea
    aria-label="Transcript"
    className={cn("min-h-0 flex-1 font-mono text-xs", FROM_BOTTOM)}
  >
    <div
      aria-label="Messages"
      className="mx-auto w-full min-w-0 max-w-3xl px-4 py-4"
      role="log"
    >
      {content(stream, executor)}
    </div>
  </ScrollArea>
);
