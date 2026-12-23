"use client";

import { useRef, useState } from "react";

import type { PreviewData, TurnState } from "../..";
import { usePlacementRefusal } from "../../chat-tools";
import { useShellSource } from "../../frame";
import type { Answer } from "../answer";
import { useAttachments } from "../attachments";
import { useControl } from "../control";
import { Header } from "../lookup";
import {
  conversationSessionOf,
  type ConversationSubject,
  subjectOf,
} from "../lookup";
import { mentionSourceOf, presenceOf } from "../multiplayer";
import { type Outgoing as Bubble, withOutbox } from "../outbox";
import {
  type Latches,
  NO_LATCHES,
  settledLatches,
  shownTurnOf,
  stopAfter,
  stopOf,
} from "../outbox";

import { offerFor, useChoice, useSettings } from "./choice";
import type { ConversationProps, LiveProps } from "./model";
import { useSending } from "./sending";
import { ConversationView } from "./view";

/** The subject as the view shows it: the messages on their way and the turn as played. */
const shownOf = (
  subject: ConversationSubject,
  shown: { readonly outbox: readonly Bubble[]; readonly turn: TurnState },
): ConversationSubject => ({
  ...subject,
  messages: withOutbox(subject.messages, shown.outbox),
  turn: shown.turn,
});

/** The people around the conversation: what a mention can name, and the strip of who is here in a Project chat or a Session. */
const peopleOf = (data: PreviewData, subject: ConversationSubject) => {
  const mentions = mentionSourceOf(data, subject.projectId);
  const presence =
    subject.kind === "project" || subject.kind === "session"
      ? presenceOf(data, subject.projectId)
      : undefined;
  return {
    ...(mentions === undefined ? {} : { mentions }),
    ...(presence === undefined ? {} : { presence }),
  };
};

/**
 * The turn as the view shows it: an answer settles a question and a stop
 * ends the working turn at once. Each latch holds until the Node's read
 * moves past it, so a later question or a later turn (with its Stop) shows
 * again, and a refused stop shows the turn working again.
 */
const useTurn = (turn: TurnState, onStop: ConversationProps["onStop"]) => {
  const [latches, setLatches] = useState<Latches>(NO_LATCHES);
  const stopPending = useRef(false);
  const settled = settledLatches(turn, latches);
  if (settled !== latches) setLatches(settled);
  const shown = shownTurnOf(turn, settled);
  const turnId = shown.kind === "working" ? shown.turnId : undefined;
  return {
    answer: (answered: boolean) => {
      setLatches((current) => ({ ...current, answered }));
    },
    ...(onStop === undefined || turnId === undefined
      ? {}
      : {
          stop: () => {
            if (stopPending.current) return;
            stopPending.current = true;
            const stopping = stopOf(turn);
            setLatches((current) => ({ ...current, stopping }));
            onStop(turnId, (outcome) => {
              stopPending.current = false;
              setLatches((current) => {
                // A later stop owns the latch; this answer is about an earlier one.
                if (current.stopping !== stopping) return current;
                const next = stopAfter(current.stopping, outcome);
                return next === undefined
                  ? { answered: current.answered }
                  : { ...current, stopping: next };
              });
            });
          },
        }),
    stopping: settled.stopping?.phase === "pending",
    turn: shown,
  };
};

/**
 * The conversation with its own state: draft, picker selection and the
 * messages on their way. A "/" command goes to `onCommand`, which runs it
 * or opens the page that does; with none, the commands that act are not
 * offered. An answer goes out as a message: the question card leaves while
 * it goes and comes back if the Node refuses it. Without `onSend` the card
 * is not offered.
 */
const Live = (props: LiveProps) => {
  const {
    attachments,
    control: port,
    data,
    drafts: _drafts,
    onCommand,
    onPickerChange,
    onSend: _onSend,
    onStop,
    queue: _queue,
    subject,
    ...rest
  } = props;
  const offer = offerFor(subject, data.pickerOptions);
  const picked = useChoice(subject, offer, onPickerChange);
  const settings = useSettings(subject, rest.onSettings, picked);
  const { choice } = picked;
  const files = useAttachments(attachments);
  const sending = useSending(props, picked, files);
  const { answer, stop, stopping, turn } = useTurn(subject.turn, onStop);
  const control = useControl(port, turn.kind === "working");
  // A new chat's first message starts a Session per executor: ask the Node for room first.
  const refusal = usePlacementRefusal(
    subject.kind === "new"
      ? [choice.executor, ...(choice.fanOut ?? [])]
      : undefined,
  );
  return (
    <ConversationView
      {...rest}
      {...sending.props}
      {...(files === undefined ? {} : { attach: files.attach })}
      {...(attachments?.file === undefined
        ? {}
        : { readFile: attachments.file })}
      choice={choice}
      {...(control === undefined ? {} : { control })}
      {...(refusal === undefined ? {} : { refusal })}
      {...settings}
      stopping={stopping}
      {...(sending.answer === undefined
        ? {}
        : {
            onAnswer: ({ text }: Answer) => {
              answer(true);
              sending.answer?.(text, (outcome) => {
                if (outcome.status === "failed") answer(false);
              });
            },
          })}
      {...(onCommand === undefined ? {} : { onCommand })}
      {...(stop === undefined ? {} : { onStop: stop })}
      pickerOptions={offer}
      {...peopleOf(data, subject)}
      subject={shownOf(subject, { outbox: sending.outgoing, turn })}
    />
  );
};

/**
 * Shows the conversation `show` names, read from `data`. Each conversation
 * mounts fresh, so the draft, the picker selection and the local sends never
 * leak from one to the next.
 */
export const Conversation = ({
  data,
  drafts,
  onPickerChange,
  onSend,
  show,
  ...rest
}: ConversationProps) => {
  const subject = subjectOf(data, show);
  const source = useShellSource();
  const sessionId = conversationSessionOf(data, show);
  const nodeKey = sessionId === undefined ? undefined : source?.nodeKey;
  const historyFind =
    source?.historyFind?.sessionId === sessionId
      ? source?.historyFind
      : undefined;
  if (subject === undefined)
    return (
      <section
        aria-label="Conversation"
        className="flex h-full min-h-0 flex-col bg-[oklch(var(--shell-canvas))]"
      >
        <Header
          end={rest.headerEnd}
          mark={{ initial: "?", kind: "initial" }}
          name="Conversation not found"
          start={rest.headerStart}
        />
        <p className="m-auto text-[length:var(--shell-fs-body)] text-[oklch(var(--shell-text-secondary))]">
          This conversation is not available.
        </p>
      </section>
    );
  return (
    <Live
      {...rest}
      data={data}
      drafts={drafts}
      historyFind={historyFind}
      key={JSON.stringify([nodeKey, subject.key, sessionId])}
      {...(nodeKey === undefined ? {} : { nodeKey })}
      onPickerChange={onPickerChange}
      onSend={onSend}
      subject={subject}
    />
  );
};
