import { AIToolCallDisplay } from "@vllnt/ui";
import { ImageIcon } from "lucide-react";

import type { ConversationMessage, ReadAttachedFile } from "../..";
import { PrincipalAvatar } from "../../people";
import { CommandChip, commandLineOf } from "../commands";
import { HtmlPreviews, type LinkContext, MessageBody } from "../message";
import type { MentionSource } from "../multiplayer";

import { AttachedFiles } from "./attached-files";

const BUBBLE =
  "max-w-[var(--shell-bubble-max-w)] rounded-[var(--shell-bubble-radius)] bg-[oklch(var(--shell-bubble-bg))] px-[var(--shell-bubble-pad-x)] py-[var(--shell-bubble-pad-y)]";

type MessageProps<TKind extends "assistant" | "person"> = Pick<
  LinkContext,
  "files" | "onOpenFile"
> & {
  readonly mentions?: MentionSource;
  readonly message: Extract<ConversationMessage, { kind: TKind }>;
};

const META =
  "m-0 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-muted))]";

/** One quiet line under a message the Node cut short. */
const CutShort = ({ truncated }: { readonly truncated?: boolean }) =>
  truncated === true ? (
    <p className={META}>The Node cut this message short.</p>
  ) : null;

type Delivery = NonNullable<
  Extract<ConversationMessage, { kind: "person" }>["delivery"]
>;

/**
 * The words under a message the Node did not take: its reason, or that the
 * Node never answered (the message may have landed, so never "not sent"),
 * and, once the composer holds the text again, where to find it.
 */
export const notSentText = ({
  restored,
  text,
  unanswered,
}: Extract<Delivery, { status: "failed" }>): string => {
  const reason = text.trim().replace(/\.$/u, "");
  const lead =
    unanswered === true
      ? "No answer from the Node"
      : `Not sent${reason === "" ? "" : `: ${reason}`}`;
  return `${lead}.${restored === true ? " Your text is back in the box." : ""}`;
};

/**
 * Under a message this page sent: "Sending…" until the Node takes it,
 * "Resuming…" while the Node resumes its Session to run it, or why it
 * refused and a Retry.
 */
const DeliveryLine = ({
  delivery,
  onRetry,
}: {
  readonly delivery: Delivery;
  readonly onRetry?: () => void;
}) =>
  delivery.status === "failed" ? (
    <p
      className={`${META} flex flex-wrap items-center justify-end gap-x-1.5 text-[oklch(var(--status-failed))]`}
      role="alert"
    >
      <span>{notSentText(delivery)}</span>
      {onRetry === undefined ? null : (
        <button
          className="rounded-[var(--radius-control)] px-1.5 py-0.5 font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))] underline underline-offset-2 outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]"
          onClick={onRetry}
          type="button"
        >
          Retry
        </button>
      )}
    </p>
  ) : (
    <p className={META} role="status">
      {delivery.status === "resuming" ? "Resuming…" : "Sending…"}
    </p>
  );

/**
 * A tool the agent ran, as the UI package's tool call: its name and output,
 * and under it a preview of each HTML block the output fences, which starts
 * on its source.
 */
export const ToolMessage = ({
  message,
}: {
  readonly message: Extract<ConversationMessage, { kind: "tool" }>;
}) => (
  <div className="flex flex-col gap-y-1">
    <AIToolCallDisplay
      output={message.output}
      status="complete"
      toolName={message.name}
    />
    <HtmlPreviews text={message.output} />
    <CutShort truncated={message.truncated} />
  </div>
);

/** The images a person's message carried, as one quiet line under it. */
const ImagesLine = ({ images }: { readonly images?: number }) =>
  images === undefined ? null : (
    <p
      className={`${META} flex items-center gap-x-1 text-[oklch(var(--shell-text-secondary))]`}
    >
      <ImageIcon aria-hidden="true" className="h-3 w-3" strokeWidth={1.5} />
      {images === 1 ? "1 image attached" : `${String(images)} images attached`}
    </p>
  );

const principalIn = (
  source: MentionSource | undefined,
  id: string | undefined,
) =>
  id === undefined
    ? undefined
    : source?.principals.find((principal) => principal.id === id);

/**
 * The bubble of a person's message. One that starts with a command the
 * Session runs shows the command as a chip, then the rest of its text; any
 * other text shows as typed.
 */
const PersonBubble = ({
  commandNames,
  context,
  message,
}: {
  readonly commandNames?: ReadonlySet<string> | undefined;
  readonly context: LinkContext;
  readonly message: Extract<ConversationMessage, { kind: "person" }>;
}) => {
  const className = `${BUBBLE} ${message.delivery?.status === "sending" ? "opacity-70" : ""}`;
  const command = commandLineOf(message.text, commandNames);
  if (command === undefined)
    return (
      <MessageBody
        className={className}
        context={context}
        text={message.text}
      />
    );
  return (
    <div className={`${className} flex flex-col gap-y-1`}>
      <CommandChip name={command.name} />
      {command.rest === "" ? null : (
        <MessageBody context={context} text={command.rest} />
      )}
    </div>
  );
};

/**
 * A person's message. The person looking sees their own on the right in a
 * bubble; another person's sits on the left under their avatar and name.
 */
export const PersonMessage = ({
  commandNames,
  mentions,
  message,
  onRetry,
  readFile,
  ...links
}: MessageProps<"person"> & {
  /** The commands the Session runs: a message that starts with one shows it as a chip. */
  readonly commandNames?: ReadonlySet<string> | undefined;
  /** Sends a refused message again; absent shows no Retry. */
  readonly onRetry?: () => void;
  /** Reads a page or drawing the message carried; absent shows its name alone. */
  readonly readFile?: ReadAttachedFile;
}) => {
  const author = principalIn(mentions, message.authorId);
  const context: LinkContext = { mentions, ...links };
  const text = (
    <>
      <PersonBubble
        commandNames={commandNames}
        context={context}
        message={message}
      />
      <CutShort truncated={message.truncated} />
      <ImagesLine
        {...(message.images === undefined ? {} : { images: message.images })}
      />
      <AttachedFiles
        {...(message.files === undefined ? {} : { files: message.files })}
        {...(readFile === undefined ? {} : { read: readFile })}
      />
      {message.delivery === undefined ? null : (
        <DeliveryLine delivery={message.delivery} onRetry={onRetry} />
      )}
    </>
  );
  if (author === undefined || author.id === mentions?.viewer.principalId)
    return <div className="flex flex-col items-end gap-y-1">{text}</div>;
  return (
    <div className="flex flex-col items-start gap-y-1">
      <span className="flex items-center gap-x-2 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]">
        <span aria-hidden="true">
          <PrincipalAvatar principal={author} />
        </span>
        {author.name}
      </span>
      {text}
    </div>
  );
};

/** An Agent's reply: its square avatar beside the text when the message names the Agent. */
export const AssistantMessage = ({
  mentions,
  message,
  ...links
}: MessageProps<"assistant">) => {
  const agent = principalIn(mentions, message.agentId);
  const context: LinkContext = { mentions, ...links };
  if (agent === undefined)
    return (
      <>
        <MessageBody context={context} text={message.text} />
        <CutShort truncated={message.truncated} />
      </>
    );
  return (
    <div className="flex items-start gap-x-2">
      <span
        aria-hidden="true"
        className="mt-[calc((var(--shell-lh-body)-1.125rem)/2)]"
      >
        <PrincipalAvatar principal={agent} />
      </span>
      <div className="min-w-0 flex-1">
        <MessageBody context={context} text={message.text} />
        <CutShort truncated={message.truncated} />
      </div>
    </div>
  );
};

/** Who wrote a message, for its screen-reader label: "You", a person's name, an Agent's name or "Reply". */
export const speakerOf = (
  mentions: MentionSource | undefined,
  message: Extract<ConversationMessage, { kind: "assistant" | "person" }>,
): string => {
  if (message.kind === "assistant")
    return principalIn(mentions, message.agentId)?.name ?? "Reply";
  const author = principalIn(mentions, message.authorId);
  return author === undefined || author.id === mentions?.viewer.principalId
    ? "You"
    : author.name;
};

/** The Node's quiet line about the Session itself, such as a move to another machine. */
export const ReceiptLine = ({ text }: { readonly text: string }) => (
  <p
    className="m-0 flex items-center gap-x-3 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-muted))] before:h-px before:flex-1 before:bg-[oklch(var(--shell-divider))] after:h-px after:flex-1 after:bg-[oklch(var(--shell-divider))]"
    role="status"
  >
    <span className="min-w-0 break-words text-center">{text}</span>
  </p>
);
