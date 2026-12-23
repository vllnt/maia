"use client";

import { useRef, useState } from "react";

import { runInBrowser, useStoredText, writeKey } from "../../../browser-store";
import type { ConversationMessage, PreviewData, TurnState } from "../..";
import { usePlacementRefusal } from "../../chat-tools";
import { useShellSource } from "../../frame";
import type { Answer } from "../answer";
import {
  type ConversationAttachments,
  type HeldFile,
  useAttachments,
} from "../attachments";
import { type ConversationControl, useControl } from "../control";
import type { DraftStore } from "../lookup";
import { Header } from "../lookup";
import {
  type ConversationRef,
  conversationSessionOf,
  type ConversationSubject,
  subjectOf,
} from "../lookup";
import { mentionSourceOf, presenceOf } from "../multiplayer";
import {
  draftAfter,
  isSending,
  type Outgoing as Bubble,
  outgoingOf,
  pendingOf,
  restoresDraft,
  type SendMode,
  type SendOptions,
  type SendOutcome,
  settledOf,
  unshadowed,
  withOutbox,
  type WriteOutcome,
} from "../outbox";
import {
  type Latches,
  NO_LATCHES,
  settledLatches,
  shownTurnOf,
  stopAfter,
  stopOf,
} from "../outbox";
import {
  choiceOf,
  choose,
  decodeChoice,
  DEFAULT_MODEL,
  MODEL_DEFAULT_EFFORT,
  phaseOf,
  type PickerChange,
  type PickerChoice,
  type PickerOffer,
  rememberChoice,
  rememberKey,
  type SessionStart,
  startProblemOf,
  startsOf,
  worktreeProblem,
} from "../picker";
import { type ConversationQueue, useQueue } from "../queue";

import type { ConversationViewProps } from "./model";
import { ConversationView } from "./view";

type Passthrough = Omit<
  ConversationViewProps,
  | "attach"
  | "choice"
  | "control"
  | "draft"
  | "mentions"
  | "onAnswer"
  | "onChoose"
  | "onCommandSent"
  | "onDraftChange"
  | "onRetry"
  | "onSend"
  | "onStop"
  | "onToggleMode"
  | "pickerOptions"
  | "presence"
  | "queueActions"
  | "queued"
  | "refusal"
  | "savingSettings"
  | "sending"
  | "sendMode"
  | "stopping"
  | "subject"
>;

export type ConversationProps = Passthrough & {
  /** What the Session takes and a reader for picked files; absent leaves the "+" off. */
  readonly attachments?: ConversationAttachments;
  /** Reads, pauses and resumes the Session; absent shows no state bar. */
  readonly control?: ConversationControl;
  readonly data: PreviewData;
  /** Keeps unsent text per conversation beyond this component's life; absent keeps it while mounted. */
  readonly drafts?: DraftStore;
  /** Called with the new selection after the person changes the executor, model or effort. */
  readonly onPickerChange?: (choice: PickerChoice) => void;
  /**
   * Called with the text of a sent message; the view shows it at once as
   * "Sending…" and keeps the text in the composer until `options.onOutcome`
   * says the Node took it. A Session with no message yet adds the Sessions it
   * starts as `options.start`, from the picker: one, or one per executor when
   * the person fans it out. `options.mode` says whether a running turn queues it or takes it live.
   */
  readonly onSend?: (text: string, options?: SendOptions) => void;
  /** Stops the running turn; `onOutcome` hears whether the Node stopped it. Absent shows no Stop. */
  readonly onStop?: (
    turnId: string,
    onOutcome: (outcome: WriteOutcome) => void,
  ) => void;
  /** Sends now, edits or removes a message waiting behind the running turn; absent shows the queue without those actions. */
  readonly queue?: ConversationQueue;
  /** Which conversation to show. */
  readonly show: ConversationRef;
};

type LiveProps = Passthrough & {
  readonly attachments?: ConversationAttachments;
  readonly control?: ConversationControl;
  readonly data: PreviewData;
  readonly drafts?: DraftStore;
  readonly onPickerChange?: ConversationProps["onPickerChange"];
  readonly onSend?: ConversationProps["onSend"];
  readonly onStop?: ConversationProps["onStop"];
  readonly queue?: ConversationQueue;
  readonly subject: ConversationSubject;
};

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
 * The unsent text of this conversation; the draft store keeps it beyond the
 * view's life. `settle` applies the Node's answer to a send of that text:
 * cleared once accepted, back in the field once refused (`draftAfter`), in
 * the store too, so a view the person left still gets it.
 */
const useDraft = (drafts: DraftStore | undefined, key: string) => {
  const [draft, setDraft] = useState(() => drafts?.read(key) ?? "");
  return {
    changeDraft: (value: string) => {
      setDraft(value);
      drafts?.write(key, value);
    },
    draft,
    /** Returns whether a refused text is in the composer, so its bubble can say so. */
    settle: (sent: string, outcome: Pick<SendOutcome, "status">): boolean => {
      const before = drafts?.read(key) ?? draft;
      setDraft((current) => draftAfter(current, sent, outcome));
      if (drafts !== undefined)
        drafts.write(key, draftAfter(drafts.read(key), sent, outcome));
      return restoresDraft(before, sent, outcome);
    },
  };
};

type Outbox = { readonly items: readonly Bubble[]; readonly next: number };

/** One message to post: its text, the transcript it goes out over, the send, and who hears the answer. */
type Post = {
  /** Hears the Node's answer; returns whether a refused text is back in the composer. */
  readonly after: (outcome: SendOutcome) => boolean;
  readonly background?: true;
  readonly deliver: (onOutcome: (outcome: SendOutcome) => void) => void;
  readonly messages: readonly ConversationMessage[];
  readonly text: string;
};

/**
 * The messages this view sent until the transcript holds them: each shows
 * "Sending…", then leaves once the transcript has it (never twice), or stays
 * as "Not sent" with Retry, which sends it again under its first command id.
 */
const useOutbox = (key: string) => {
  const [outbox, setOutbox] = useState<Outbox>({ items: [], next: 1 });
  const answered = (id: string, outcome: SendOutcome, restored: boolean) => {
    setOutbox((current) => ({
      ...current,
      items: current.items.flatMap((item) => {
        if (item.id !== id) return [item];
        const settled = settledOf(item, outcome, restored);
        return settled === undefined ? [] : [settled];
      }),
    }));
  };
  return {
    items: outbox.items,
    /** Shows `text` as sending, then runs `deliver`, whose answer settles the bubble and reaches `after`. */
    post: ({ after, background, deliver, messages, text }: Post) => {
      const id = `${key}:out:${String(outbox.next)}`;
      setOutbox((current) => ({
        // Sending the same text again replaces the refused copy.
        items: [
          ...current.items.filter(
            (item) => item.status !== "failed" || item.text !== text,
          ),
          {
            ...outgoingOf(id, text, messages),
            ...(background ? { background } : {}),
          },
        ],
        next: current.next + 1,
      }));
      deliver((outcome) => {
        answered(id, outcome, after(outcome));
      });
    },
    retry: (id: string) => {
      const item = outbox.items.find((candidate) => candidate.id === id);
      if (item?.retry === undefined) return;
      setOutbox((current) => ({
        ...current,
        items: current.items.map((candidate) =>
          candidate.id === id ? { ...candidate, status: "sending" } : candidate,
        ),
      }));
      item.retry();
    },
  };
};

/** Where this browser keeps what Enter does while a turn runs. */
const SEND_MODE_KEY = "maia.chat.running-send";

/**
 * What a message to a running turn does: queue (the default) or steer
 * (D-357), switched with one press and remembered in this browser.
 */
const useSendMode = () => {
  const stored = useStoredText(SEND_MODE_KEY);
  const [picked, setPicked] = useState<SendMode>();
  const mode: SendMode = picked ?? (stored === "steer" ? "steer" : "queue");
  return {
    mode,
    toggle: () => {
      const next: SendMode = mode === "queue" ? "steer" : "queue";
      setPicked(next);
      runInBrowser(writeKey(SEND_MODE_KEY, next));
    },
  };
};

/**
 * What the picker offers this conversation: a new Session alone offers a
 * worktree, since worktrees belong to normal Sessions the message creates,
 * never to an Agent's chat or the Project's manager.
 */
export const offerFor = (
  subject: ConversationSubject,
  options: PickerOffer | undefined,
): PickerOffer | undefined => {
  if (subject.kind === "new" || options === undefined) return options;
  const { worktrees: _none, ...offer } = options;
  const { connectionId, executor } = subject.picker;
  if (
    phaseOf(subject.kind) !== "started" ||
    connectionId === undefined ||
    offer.accountModels === undefined
  )
    return offer;
  const catalog = offer.accountModels.get(connectionId);
  return {
    ...offer,
    executors: offer.executors.map((entry) => {
      if (entry.id !== executor || entry.connectionId === connectionId)
        return entry;
      const {
        modelAccounts: _oldAccounts,
        modelFacts: _oldFacts,
        ...kept
      } = entry;
      return { ...kept, connectionId, ...(catalog ?? { models: [] }) };
    }),
  };
};

/** The Project whose new Sessions remember the picker's last choice: a new Session's draft. */
const rememberedProject = (subject: ConversationSubject) =>
  phaseOf(subject.kind) === "new" ? subject.projectId : undefined;

/** Running model and effort always come from the Session, including after a local pick. */
export const currentChoice = (
  subject: ConversationSubject,
  options: PickerOffer | undefined,
  local: PickerChoice | undefined,
): PickerChoice => {
  const current = choiceOf(subject.picker, options, subject.machine);
  if (phaseOf(subject.kind) !== "started") return local ?? current;
  const { effort: _effort, model: _model, ...other } = local ?? {};
  return { ...current, ...other };
};

/**
 * The picker's selection; a change reaches `onPickerChange` too. A new
 * Session of a Project starts from the choice this browser last made there
 * while it still fits the offer; a choice made on this page wins.
 */
const useChoice = (
  subject: ConversationSubject,
  options: PickerOffer | undefined,
  onPickerChange: ConversationProps["onPickerChange"],
) => {
  const [picked, setPicked] = useState<PickerChoice | undefined>();
  const projectId = rememberedProject(subject);
  const stored = useStoredText(rememberKey(projectId ?? ""));
  const recalled =
    projectId === undefined || options === undefined
      ? undefined
      : decodeChoice(stored, options);
  const choice = currentChoice(subject, options, picked ?? recalled);
  return {
    change: (change: PickerChange) => {
      if (options === undefined) return;
      const next = choose(choice, options, change);
      setPicked(next);
      if (projectId !== undefined)
        runInBrowser(rememberChoice(projectId, next));
      onPickerChange?.(next);
    },
    choice,
    ...(options === undefined ? {} : { offer: options }),
    setChoice: setPicked,
  };
};

/**
 * A picker change, and for a started Session whose data marks the model or
 * effort changeable, the same change sent to the Node (`onSettings`). A
 * refusal leaves the Node's choice in view. Ignore picks until the write
 * settles and submit each change at the revision the picker displays.
 */
export const chooseOf =
  (
    subject: ConversationSubject,
    {
      onPending,
      onSettings,
      pending,
    }: {
      readonly onPending?: (pending: boolean) => void;
      readonly onSettings: ConversationViewProps["onSettings"];
      readonly pending: { current: boolean };
    },
    {
      change,
      choice,
      offer,
    }: Pick<ReturnType<typeof useChoice>, "change" | "choice" | "offer">,
  ) =>
  (next: PickerChange) => {
    const { changeable, revision } = subject.picker;
    if (onSettings === undefined || phaseOf(subject.kind) !== "started") {
      change(next);
      return;
    }
    if (next.kind === "model" && next.value === DEFAULT_MODEL) return;
    const field =
      next.kind === "effort" && changeable?.effort === true
        ? "effort"
        : next.kind === "model" && changeable?.model === true
          ? "model"
          : undefined;
    if (field === undefined) {
      change(next);
      return;
    }
    const value =
      field === "effort" && next.value === MODEL_DEFAULT_EFFORT
        ? null
        : next.value;
    if (pending.current || choice[field] === value) return;
    const selected = offer === undefined ? choice : choose(choice, offer, next);
    pending.current = true;
    onPending?.(true);
    onSettings(
      {
        ...(field === "model"
          ? {
              model: next.value,
              ...(choice.effort === undefined
                ? {}
                : { effort: selected.effort ?? null }),
            }
          : { effort: value }),
        ...(revision === undefined ? {} : { expectedRevision: revision }),
      },
      () => {
        pending.current = false;
        onPending?.(false);
      },
    );
  };

/**
 * Why the send waits, in the picker's words: a new Session's executor that
 * cannot start (signed out, not installed), or a worktree the Node would
 * refuse. The picker shows the first beside its chip.
 */
const heldBy = (
  subject: ConversationSubject,
  { choice, offer }: Pick<Picked, "choice" | "offer">,
) =>
  (offer !== undefined && phaseOf(subject.kind) === "new"
    ? startProblemOf(choice, offer)
    : undefined) ??
  (choice.checkout === "worktree" ? worktreeProblem(choice) : undefined);

/**
 * What a message carries to the Sessions it starts while the conversation
 * has no message yet; nothing on a started one. A fan-out, like Mod+Enter,
 * starts in the background: the page stays on its draft.
 */
const startOf = (
  subject: ConversationSubject,
  { choice, offer }: Pick<Picked, "choice" | "offer">,
  background: boolean,
): SessionStart | undefined => {
  if (offer === undefined || phaseOf(subject.kind) !== "new") return undefined;
  const starts = startsOf(choice, offer);
  return background || starts.length > 1
    ? { background: true, starts }
    : { starts };
};

type Picked = {
  readonly choice: PickerChoice;
  readonly offer?: PickerOffer;
  readonly setChoice: (choice: PickerChoice) => void;
};

/** The files the next message carries, and how to empty the composer of them once the Node took it. */
type Carried = {
  readonly clear: () => void;
  readonly files: readonly HeldFile[];
};

type Outgoing = Picked & {
  readonly carried?: Carried;
  readonly onSend: ConversationProps["onSend"];
  readonly post: ReturnType<typeof useOutbox>["post"];
  readonly settle: ReturnType<typeof useDraft>["settle"];
  readonly subject: ConversationSubject;
};

/**
 * Sends the draft. The text stays in the composer until the Node takes it;
 * a message to the conversation shows at once as "Sending…" and reconciles
 * with the transcript. Every start drops a host permission mode from the
 * page's choice: its consent covers that one Session. A start in the
 * background shows nothing here and keeps the other choices for the next
 * draft, less a typed branch, which one Session alone can take.
 */
export const sendOut = (
  out: Outgoing,
  text: string,
  {
    background,
    mode,
  }: { readonly background: boolean; readonly mode: SendMode },
) => {
  const { carried, choice, onSend, post, setChoice, settle, subject } = out;
  if (heldBy(subject, out) !== undefined || onSend === undefined) return;
  const start = startOf(subject, out, background);
  const files = start === undefined ? (carried?.files ?? []) : [];
  const after = (outcome: SendOutcome) => {
    if (outcome.status === "accepted" && files.length > 0) carried?.clear();
    return settle(text, outcome);
  };
  const { permission: _consented, ...kept } = choice;
  if (start?.background === true) {
    const { branch: _taken, ...next } = kept;
    setChoice(next);
    post({
      after,
      background: true,
      deliver: (onOutcome) => {
        onSend(text, { onOutcome, start });
      },
      messages: subject.messages,
      text,
    });
    return;
  }
  if (start !== undefined) setChoice(kept);
  post({
    after,
    deliver: (onOutcome) => {
      onSend(text, {
        ...(files.length === 0 ? {} : { attachments: files }),
        mode,
        onOutcome,
        ...(start === undefined ? {} : { start }),
      });
    },
    messages: subject.messages,
    text,
  });
};

/**
 * An answer to the Session's question, sent like a message: "Sending…"
 * until the Node takes it, else "Not sent" with Retry and the text back in
 * the composer. `after` hears how the Node took it.
 */
export const answerOut = (
  {
    onSend,
    post,
    settle,
    subject,
  }: Pick<Outgoing, "onSend" | "post" | "settle" | "subject">,
  text: string,
  {
    after,
    mode,
  }: {
    readonly after: (outcome: SendOutcome) => void;
    readonly mode: SendMode;
  },
) => {
  if (onSend === undefined) return;
  post({
    after: (outcome) => {
      const restored = settle(text, outcome);
      after(outcome);
      return restored;
    },
    deliver: (onOutcome) => {
      onSend(text, { mode, onOutcome });
    },
    messages: subject.messages,
    text,
  });
};

/**
 * The view's two sends: Enter (queued or steering while a turn runs), and
 * Mod+Enter's start in the background on a New Session page that has the
 * Node's offer.
 */
const sendsOf = (out: Outgoing) => ({
  onSend: (text: string, mode: SendMode = "queue") => {
    sendOut(out, text, { background: false, mode });
  },
  ...(out.subject.kind === "new" && out.offer !== undefined
    ? {
        onSendInBackground: (text: string) => {
          sendOut(out, text, { background: true, mode: "queue" });
        },
      }
    : {}),
});

/**
 * Everything the composer sends with: the draft (kept until the Node takes
 * a message), the bubbles on their way, queue or steer for a running turn,
 * and the queue over the composer with Send now, Edit and Remove. `outgoing` feeds the
 * transcript; `props` goes to the view as is.
 */
const useSending = (
  {
    drafts,
    onSend,
    queue,
    subject,
  }: Pick<LiveProps, "drafts" | "onSend" | "queue" | "subject">,
  picked: Picked,
  carried?: Carried,
) => {
  const { changeDraft, draft, settle } = useDraft(drafts, subject.key);
  const { items, post, retry } = useOutbox(subject.key);
  const { mode, toggle } = useSendMode();
  const { actions, rows } = useQueue(subject.queue, queue);
  const out = {
    ...picked,
    ...(carried === undefined ? {} : { carried }),
    onSend,
    post,
    settle,
    subject,
  };
  return {
    ...(onSend === undefined
      ? {}
      : {
          answer: (text: string, after: (outcome: SendOutcome) => void) => {
            answerOut(out, text, { after, mode });
          },
        }),
    outgoing: items,
    props: {
      draft,
      onCommandSent: (line: string) => {
        settle(line, { status: "accepted" });
      },
      onDraftChange: changeDraft,
      onRetry: retry,
      onToggleMode: toggle,
      ...(actions === undefined ? {} : { queueActions: actions }),
      queued: unshadowed(rows, pendingOf(items, subject.messages)),
      sending: isSending(items),
      sendMode: mode,
      ...sendsOf(out),
    },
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

const useSettings = (
  subject: ConversationSubject,
  onSettings: LiveProps["onSettings"],
  picked: ReturnType<typeof useChoice>,
) => {
  const pending = useRef(false);
  const [savingSettings, setSavingSettings] = useState(false);
  return {
    isSendHeld: () => pending.current,
    onChoose: (next: PickerChange) => {
      chooseOf(
        subject,
        { onPending: setSavingSettings, onSettings, pending },
        picked,
      )(next);
    },
    savingSettings,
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
