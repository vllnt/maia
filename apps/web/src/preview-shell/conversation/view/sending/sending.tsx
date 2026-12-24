"use client";

import { useEffect, useEffectEvent, useState } from "react";

import {
  runInBrowser,
  useStoredText,
  writeKey,
} from "../../../../browser-store";
import type { ConversationMessage } from "../../..";
import type { HeldFile } from "../../attachments";
import type { DraftStore } from "../../lookup";
import type { ConversationSubject } from "../../lookup";
import {
  draftAfter,
  editedOf,
  isSending,
  landedOf,
  type Outgoing as Bubble,
  outgoingOf,
  pendingOf,
  restoresDraft,
  type SendMode,
  type SendOutcome,
  settledOf,
  unshadowed,
} from "../../outbox";
import {
  phaseOf,
  type SessionStart,
  startProblemOf,
  startsOf,
  worktreeProblem,
} from "../../picker";
import { useQueue } from "../../queue";
import type { Picked } from "../choice";
import type { ConversationProps, LiveProps } from "../model";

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
    /** Forgets bubbles whose message the transcript holds; the transcript hides them already. */
    drop: (ids: readonly string[]) => {
      setOutbox((current) => ({
        ...current,
        items: current.items.filter((item) => !ids.includes(item.id)),
      }));
    },
    /** The person typed in the composer: they own any text that went back in the field. */
    edited: () => {
      setOutbox((current) => {
        const items = editedOf(current.items);
        return items === current.items ? current : { ...current, items };
      });
    },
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
export const useSending = (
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
  const { drop, edited, items, post, retry } = useOutbox(subject.key);
  const { mode, toggle } = useSendMode();
  // A send the client gave up on that the Node took left its text in the
  // composer: once the transcript holds it, clear that copy unless the
  // person typed in the composer since.
  const landed = landedOf(items, subject.messages);
  const landedIds = landed.map(({ id }) => id).join(" ");
  const land = useEffectEvent(() => {
    landed.forEach(({ text }) => {
      settle(text, { status: "accepted" });
    });
    drop(landed.map(({ id }) => id));
  });
  useEffect(() => {
    if (landedIds !== "") land();
  }, [landedIds]);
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
      onDraftChange: (value: string) => {
        changeDraft(value);
        edited();
      },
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
